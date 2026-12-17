/**
 * Reading what was thrown without trusting it to be an Error. AWS SDK
 * errors are told apart by `name` ("ConditionalCheckFailedException",
 * "ExecutionDoesNotExist", ...), and a catch block receives `unknown`.
 */

/** The thrown value's `name`, if it has a string one. */
export function errorName(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "name" in error) {
    return typeof error.name === "string" ? error.name : undefined;
  }
  return undefined;
}

/** The thrown value's `message`, or the value itself as a string. */
export function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    if (typeof error.message === "string") return error.message;
  }
  return String(error);
}
