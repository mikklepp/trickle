import {
  DynamoDBClient,
  QueryCommand,
  type QueryCommandInput,
  type QueryCommandOutput,
} from "@aws-sdk/client-dynamodb";
import { unmarshall } from "@aws-sdk/util-dynamodb";
import { verifyToken } from "./auth.ts";
import { classifyEvent } from "./event-classifier.ts";
import { computeJobMetrics } from "./event-metrics.ts";
import type { APIGatewayProxyEventV2 } from "aws-lambda";

const dynamodb = new DynamoDBClient({});
const tableName = process.env.EMAIL_EVENTS_TABLE_NAME || "trickle-email-events";

interface EmailEvent {
  timestamp: number;
  recipient: string;
  eventType: string;
  messageId: string;
  jobId: string;
  details?: Record<string, unknown>;
}

interface ClassifiedEmailEvent extends EmailEvent {
  severity: string;
  category?: string;
  icon: string;
  interpretation: string;
  recommendation: string;
  requiresAction: boolean;
}

interface EventSummary {
  [eventType: string]: number;
}

/**
 * Get aggregated email event counts by type for a specific job
 */
export async function summary(event: APIGatewayProxyEventV2) {
  try {
    // Verify authentication
    const token = event.headers?.authorization?.replace("Bearer ", "");
    const auth = await verifyToken(token);
    if (!auth) {
      return {
        statusCode: 401,
        body: JSON.stringify({ error: "Unauthorized" }),
      };
    }

    const jobId = event.pathParameters?.jobId;
    if (!jobId) {
      return {
        statusCode: 400,
        body: JSON.stringify({ error: "jobId is required" }),
      };
    }

    // Initialize summary with all event types
    const summary: EventSummary = {
      Send: 0,
      Delivery: 0,
      Bounce: 0,
      Complaint: 0,
      Reject: 0,
      DeliveryDelay: 0,
      Open: 0,
      Click: 0,
    };

    // Count events by type. A single Query stops at 1MB, so page through
    // everything or large jobs silently under-count.
    let lastEvalKey: QueryCommandOutput["LastEvaluatedKey"] = undefined;
    do {
      const page = await dynamodb.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: "jobId = :jobId",
          ExpressionAttributeValues: {
            ":jobId": { S: jobId },
          },
          ProjectionExpression: "eventType",
          ExclusiveStartKey: lastEvalKey,
        })
      );
      for (const item of page.Items ?? []) {
        const eventType = unmarshall(item).eventType as string;
        if (eventType && Object.hasOwn(summary, eventType)) {
          summary[eventType]++;
        }
      }
      lastEvalKey = page.LastEvaluatedKey;
    } while (lastEvalKey);

    return {
      statusCode: 200,
      body: JSON.stringify(summary),
    };
  } catch (error) {
    console.error("Error querying email event summary:", error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: "Failed to query email events" }),
    };
  }
}

/**
 * Get email events for a specific job with classifications, recommendations, and pagination
 */
export async function logs(event: APIGatewayProxyEventV2) {
  try {
    // Verify authentication
    const token = event.headers?.authorization?.replace("Bearer ", "");
    const auth = await verifyToken(token);
    if (!auth) {
      return {
        statusCode: 401,
        body: JSON.stringify({ error: "Unauthorized" }),
      };
    }

    const jobId = event.pathParameters?.jobId;
    if (!jobId) {
      return {
        statusCode: 400,
        body: JSON.stringify({ error: "jobId is required" }),
      };
    }

    // Get optional filters from query parameters
    const eventType = event.queryStringParameters?.eventType || null;
    const recipientFilter = event.queryStringParameters?.recipient || null;
    const nextTokenParam = event.queryStringParameters?.nextToken || null;
    const bounceCategoryRaw = event.queryStringParameters?.bounceCategory || null;
    const bounceCategory: "hard" | "soft" | null =
      bounceCategoryRaw === "hard" || bounceCategoryRaw === "soft" ? bounceCategoryRaw : null;

    // Page size
    let limit = parseInt(event.queryStringParameters?.limit || "100", 10);
    if (limit < 1 || limit > 1000) limit = 100;

    // Get totalRecipients if provided (for metric calculations)
    const totalRecipients = event.queryStringParameters?.totalRecipients
      ? parseInt(event.queryStringParameters.totalRecipients, 10)
      : 0;

    // Parse pagination token if provided
    let exclusiveStartKey: QueryCommandInput["ExclusiveStartKey"] = undefined;
    if (nextTokenParam) {
      try {
        exclusiveStartKey = JSON.parse(nextTokenParam);
      } catch (err) {
        console.error("Invalid pagination token:", err);
        return {
          statusCode: 400,
          body: JSON.stringify({ error: "Invalid pagination token" }),
        };
      }
    }

    const classifiedEvents: ClassifiedEmailEvent[] = [];
    let lastEvalKey: QueryCommandOutput["LastEvaluatedKey"] = exclusiveStartKey;
    let lastAcceptedKey: QueryCommandOutput["LastEvaluatedKey"] = undefined;
    const MAX_INNER_PAGES = 20;
    let innerPages = 0;

    // Loop until we have enough filtered results or run out of data.
    // Filtering happens after DynamoDB returns its Limit-bounded page, so
    // a single Query may yield zero matches even when the job has plenty.
    while (classifiedEvents.length < limit && innerPages < MAX_INNER_PAGES) {
      innerPages++;
      const queryResult = await dynamodb.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: "jobId = :jobId",
          ExpressionAttributeValues: {
            ":jobId": { S: jobId },
          },
          ScanIndexForward: false, // eventKey leads with the event time: latest first
          Limit: limit,
          ExclusiveStartKey: lastEvalKey,
        })
      );

      for (const item of queryResult.Items ?? []) {
        if (classifiedEvents.length >= limit) break;

        // eventKey is the table's sort key (see ses-events-processor.ts).
        const unmarshalled = unmarshall(item) as EmailEvent & { eventKey: string };
        const email: EmailEvent = {
          jobId: unmarshalled.jobId,
          timestamp: unmarshalled.timestamp,
          recipient: unmarshalled.recipient,
          eventType: unmarshalled.eventType,
          messageId: unmarshalled.messageId,
          details: unmarshalled.details,
        };

        if (eventType && email.eventType !== eventType) continue;

        if (bounceCategory) {
          if (email.eventType !== "Bounce") continue;
          const bt = email.details?.bounceType;
          if (bounceCategory === "hard" && bt !== "Permanent") continue;
          if (bounceCategory === "soft" && bt !== "Transient") continue;
        }

        if (
          recipientFilter &&
          !email.recipient.toLowerCase().includes(recipientFilter.toLowerCase())
        ) {
          continue;
        }

        const classification = classifyEvent(email);
        classifiedEvents.push({ ...email, ...classification });
        lastAcceptedKey = {
          jobId: { S: unmarshalled.jobId },
          eventKey: { S: unmarshalled.eventKey },
        };
      }

      lastEvalKey = queryResult.LastEvaluatedKey;
      if (!lastEvalKey) break;
    }

    let nextToken: string | null = null;
    if (classifiedEvents.length >= limit && lastAcceptedKey) {
      nextToken = JSON.stringify(lastAcceptedKey);
    } else if (lastEvalKey && innerPages >= MAX_INNER_PAGES) {
      nextToken = JSON.stringify(lastEvalKey);
    }

    // Compute job metrics
    const jobMetrics = await computeJobMetrics(jobId, totalRecipients);

    return {
      statusCode: 200,
      body: JSON.stringify({
        events: classifiedEvents,
        count: classifiedEvents.length,
        nextToken,
        filters: {
          eventType: eventType || null,
          recipient: recipientFilter || null,
          bounceCategory,
        },
        jobMetrics,
      }),
    };
  } catch (error) {
    console.error("Error querying email event logs:", error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: "Failed to query email events" }),
    };
  }
}
