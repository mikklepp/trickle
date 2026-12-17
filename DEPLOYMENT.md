# CDK Migration Guide

This document describes the migration from SST to AWS CDK for the Trickle email service.

## Overview

The infrastructure has been migrated from SST v3 (Pulumi-based) to AWS CDK v2. This provides:

- **Stability**: CDK is AWS's official IaC tool with mature, well-tested constructs
- **Better deployment reliability**: Uses CloudFormation natively, no separate state management
- **Wider community support**: Larger ecosystem, more examples, better documentation
- **Full AWS integration**: Direct access to all CloudFormation features

## Prerequisites

- Node.js 20+
- AWS CLI configured with credentials (`aws configure`)
- AWS account with appropriate permissions
- Domain hosted in Route53 (qed.fi in this case)

**Important**: Ensure your AWS credentials are configured properly:
```bash
aws configure
# or
export AWS_PROFILE=your-profile
```

The CDK requires account and region information from your AWS configuration to synthesize the stack.

## Project Structure

The project is organized as an pnpm workspaces monorepo:

```
trickle/
├── package.json           # Root config with workspaces & orchestration scripts
├── pnpm-lock.yaml         # Single lock file for all workspaces
├── backend/
│   ├── package.json      # Backend Lambda dependencies
│   ├── tsconfig.json     # Backend TypeScript config
│   └── functions/        # Lambda function code
├── cdk/
│   ├── package.json      # CDK dependencies
│   ├── tsconfig.json     # CDK TypeScript config
│   └── lib/              # Infrastructure code
└── frontend/
    ├── package.json      # Frontend dependencies
    └── src/              # React application
```

**pnpm workspaces:**
- Single `pnpm install` at root installs all workspace dependencies
- Each workspace sees only the dependencies it declares (no hoisting)
- Single `pnpm-lock.yaml` for consistent versions
- The pnpm version is pinned by `packageManager` in `package.json`

## Initial Setup

### 1. Install all dependencies

```bash
# From project root - installs all workspaces
pnpm install
```

That's it! pnpm installs dependencies for backend, cdk, and frontend.

### 2. Bootstrap CDK (one-time per account/region)

```bash
# Set your AWS region
export AWS_REGION=eu-north-1

# Bootstrap CDK in your account
pnpm exec cdk bootstrap aws://ACCOUNT-ID/$AWS_REGION
```

Replace `ACCOUNT-ID` with your AWS account ID (can get from `aws sts get-caller-identity`).

### 3. Build the CDK project

```bash
pnpm run build
```

## Root-Level Scripts

The root `package.json` orchestrates the workspaces:

| Script | Description |
|--------|-------------|
| `pnpm install` | Install all workspace dependencies (backend + CDK + frontend) |
| `pnpm run typecheck` | Run TypeScript checks on all workspaces |
| `pnpm run build` | Build backend, frontend, then CDK (in that order: synth deploys the built frontend) |
| `pnpm cdk:deploy` | Build everything, then deploy via CDK |
| `pnpm run diff` | Show deployment diff |
| `pnpm run synth` | Synthesize CloudFormation template |
| `pnpm run destroy` | Destroy CDK stack |
| `pnpm run format` | Format all code with oxfmt |
| `pnpm run format:check` | Check code formatting |

Deploying is `pnpm cdk:deploy`, not `pnpm deploy`: that is a built-in pnpm command that packages a workspace into a folder.

## Deployment

### Environment Variables

The stack requires the following environment variables:

| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `CDK_STAGE` | Deployment stage/environment | No | Current username |
| `AWS_REGION` | AWS region to deploy to (`CDK_REGION` wins if set) | No | eu-north-1 |
| `AUTH_USERNAME` | Admin username for login | Yes | - |
| `AUTH_PASSWORD` | Admin password for login | Yes | - |
| `AUTH_SECRET` | JWT signing secret | No | Auto-generated |

### Deploy a Personal Stage

Each developer can deploy their own isolated stage:

```bash
# Set credentials (from project root)
export AUTH_USERNAME=admin
export AUTH_PASSWORD=your-secure-password
export AWS_REGION=eu-north-1

# Deploy (automatically builds + deploys, uses your username as stage)
pnpm cdk:deploy

# Or specify a custom stage
CDK_STAGE=mikko pnpm cdk:deploy

# Preview changes before deploying
pnpm run diff
```

This creates:
- Stack: `trickle-mikko`
- Frontend: `https://mikko.trickle.qed.fi`
- API: `https://api.mikko.trickle.qed.fi`
- DynamoDB tables: `trickle-jobs-mikko`, `trickle-config-mikko`
- S3 buckets: `trickle-attachments-mikko-ACCOUNT`, `trickle-frontend-mikko-ACCOUNT`

### Deploy to Production

```bash
CDK_STAGE=production CDK_REGION=eu-north-1 pnpm cdk:deploy
```

Production runs in **eu-north-1**; CI (`deploy.yml`) deploys it there on every push to `main`.

This creates:
- Stack: `trickle-production`
- Frontend: `https://trickle.qed.fi`
- API: `https://api.trickle.qed.fi`

### Moving production to eu-north-1 (one-off, 2026)

Production ran in eu-west-1 on the EventBridge-Scheduler pipeline. The move
retires that stack and deploys the Step Functions pipeline fresh in
eu-north-1 under the same names, so nothing has to run side by side. The
UI and API are unreachable for roughly 30–40 minutes (mostly CloudFront
releasing and re-creating `trickle.qed.fi`); sending is unaffected because
step 1 waits until nothing is in flight. The identical stack was verified
end to end in eu-north-1 as stage `e2e` first.

Already in place: SES production access in eu-north-1 (same quota),
`qed.fi` DKIM verified there, and the `mail.qed.fi` MAIL FROM MX pointing
at `feedback-smtp.eu-north-1.amazonses.com`. CDK is bootstrapped there.

Every script step below is a dry run without `--apply`; read its output
before re-running with it.

1. **Nothing in flight.** Pick a time with no job sending, then:
   ```bash
   node scripts/migrate-region.mjs preflight --stage production --from eu-west-1 --to eu-north-1
   ```
   It must report no schedules left. Unfinished `pending` jobs with no
   schedules are leftovers of the old creation timeout, not in-flight work.
2. **Seed suppression.** eu-west-1 never had account-level suppression on,
   so its known-bad addresses exist only as bounce/complaint events:
   ```bash
   node scripts/migrate-region.mjs seed-suppression --stage production --from eu-west-1 --to eu-north-1 [--apply]
   ```
3. **Retire eu-west-1.** Destroy only the main stack. `pnpm run destroy` is
   `cdk destroy --all`, which would also delete the us-east-1 certificate
   stack that the new deployment reuses:
   `cd cdk && CDK_STAGE=production CDK_REGION=eu-west-1 pnpm exec cdk destroy TrickleStack-production --force`.
   The jobs, config and events tables and both S3 buckets are RETAINed and
   survive; everything else (functions, API domain, DNS records,
   CloudFront) is deleted, which frees the domains. Bucket names carry the
   region, so the retained buckets do not block the new ones.
4. **Deploy to eu-north-1.** Merge to `main`: CI deploys to eu-north-1 with
   the production credentials from the repository secrets. (A local
   `pnpm cdk:deploy` would use your `cdk/.env` credentials instead.)
5. **Copy config** (rate limit, default headers):
   ```bash
   node scripts/migrate-region.mjs copy-config --stage production --from eu-west-1 --to eu-north-1 [--apply]
   ```
6. **Check.** Log in at `https://trickle.qed.fi`, send to a few
   `success@simulator.amazonses.com` addresses, confirm the job completes
   and its Send/Delivery events appear. Confirm the `trickle-alerts-production`
   email subscription if `ALERT_EMAIL` is set.
7. **Later.** The retained eu-west-1 tables and buckets only hold 30-day
   history; delete them once it is no longer wanted (the tables
   `trickle-{jobs,config,email-events}-production` and the buckets
   `trickle-{attachments,frontend}-production-<account>`, all in eu-west-1). Then remove the `CDK_REGION` repository
   secret, which nothing reads any more.

## Frontend Deployment

The CDK stack automatically deploys the frontend. When you run `pnpm cdk:deploy` from the project root, it:

1. Runs `pnpm run build`: typechecks the backend, builds the frontend, then
   synthesizes the CDK app into `cdk/cdk.out` (bundling the Lambdas)
2. Deploys that synthesized output with `cdk deploy --app cdk.out`, so nothing
   is synthesized twice

The frontend build is copied to S3 and distributed via CloudFront automatically. No manual steps needed!

## Common Commands

All commands run from project root:

```bash
# Check types across all projects
pnpm run typecheck

# Build everything (frontend + CDK)
pnpm run build

# Show deployment diff
pnpm run diff

# Preview CloudFormation template
pnpm run synth

# Deploy (auto-builds first)
pnpm cdk:deploy

# Destroy stack (careful!)
pnpm run destroy

# Format code
pnpm run format
```

## Stage Management

### Multiple Parallel Stages

You can have multiple stages running simultaneously:

```bash
# Developer 1
CDK_STAGE=alice pnpm cdk:deploy

# Developer 2
CDK_STAGE=bob pnpm cdk:deploy

# Staging
CDK_STAGE=staging pnpm cdk:deploy

# Production
CDK_STAGE=production pnpm cdk:deploy
```

Each stage is completely isolated with its own:
- Lambda functions
- DynamoDB tables
- S3 buckets
- API Gateway
- CloudFront distribution
- DNS records

### Switching Between Stages

The stack name includes the stage, so CDK knows which one to update:

```bash
# Update alice's stage
CDK_STAGE=alice pnpm cdk:deploy

# Update bob's stage
CDK_STAGE=bob pnpm cdk:deploy
```

## Resource Naming

Resources follow these naming conventions:

| Resource Type | Format | Example |
|---------------|--------|---------|
| Stack | `trickle-{stage}` | `trickle-mikko` |
| Lambda | `trickle-{stage}-{function}` | `trickle-mikko-send-job-send-one` |
| DynamoDB | `trickle-{table}-{stage}` | `trickle-jobs-mikko` |
| S3 Bucket | `trickle-{purpose}-{stage}-{region}-{account}` | `trickle-attachments-mikko-eu-north-1-123456789` |
| Secrets | `trickle-{stage}` | `trickle-mikko` |

## Differences from SST

### Code Changes

Lambda functions were updated to use environment variables instead of SST's `Resource` pattern:

**Before (SST):**
```typescript
import { Resource } from "sst";

TableName: Resource.JobsTable.name
```

**After (CDK):**
```typescript
TableName: process.env.JOBS_TABLE_NAME!
```

### Deployment Workflow

**SST:**
```bash
AUTH_USERNAME=user AUTH_PASSWORD=pass pnpm cdk:deploy
```

**CDK:**
```bash
cd cdk
export AUTH_USERNAME=user
export AUTH_PASSWORD=pass
pnpm cdk:deploy
```

### Live Development

SST's `sst dev` with live Lambda reloading is not available in CDK. For local development:

1. Deploy to your personal stage
2. Make changes
3. Redeploy: `pnpm cdk:deploy`

Alternatively, use SAM local: `sam local start-api` (requires additional setup).

### Resource References

**SST:** Automatic resource linking with `Resource.X.name`

**CDK:** Explicit environment variables passed to Lambda functions in the stack definition

### State Management

**SST:** Uses Pulumi state (stored in AWS)

**CDK:** Uses CloudFormation stacks (native AWS)

## Architecture

### Infrastructure Stack (`cdk/lib/trickle-stack.ts`)

The single `TrickleStack` contains all resources:

1. **Secrets Manager** - Authentication credentials
2. **S3 Buckets** - Attachments (with 7-day lifecycle) and frontend hosting
3. **DynamoDB Tables** - Jobs (with user and send-queue GSIs), Recipients, Config, Email events
4. **Step Functions** - `SendJob` state machine: one execution per job, sending its recipients one at a time
5. **Lambda Functions**:
   - Send pipeline tasks (begin, send one, record outcome, finalize) and a 1-minute queue reconciler
   - API handlers (auth, senders, email send/status/list/cancel/recipients, events, config, quota)
   - SES events processor (SNS subscriber)
6. **SQS Queue** - On-failure queue for SES events that could not be stored
7. **API Gateway v2** - HTTP API with custom domain
8. **CloudFront** - Frontend distribution with custom domain
9. **Route53** - A records for custom domains
10. **ACM Certificates** - SSL for API and frontend

### Environment-Specific Configuration

The stack adapts based on stage:

**Production (`stage === 'production'`)**:
- Domains: `trickle.qed.fi`, `api.trickle.qed.fi`
- Removal policy: RETAIN (data persists after stack deletion)
- Auto-delete objects: false

**Non-Production**:
- Domains: `{stage}.trickle.qed.fi`, `api.{stage}.trickle.qed.fi`
- Removal policy: DESTROY (clean deletion)
- Auto-delete objects: true

## Troubleshooting

### Certificate Validation Timeout

If deployment hangs on certificate creation:

1. Check Route53 has the hosted zone for `qed.fi`
2. Ensure DNS is properly configured
3. Wait up to 30 minutes for DNS propagation

### Stack Already Exists

If you get a "stack already exists" error:

```bash
# List existing stacks
aws cloudformation list-stacks --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE

# If needed, delete old stack
CDK_STAGE=your-stage pnpm run destroy
```

### Lambda Deployment Fails

Ensure all Lambda dependencies are installed:

```bash
cd backend/functions/api
pnpm install

cd ../worker
pnpm install
```

### Frontend Not Updating

CloudFront caches aggressively. After deployment:

1. Wait 5-10 minutes
2. Hard refresh browser (Cmd+Shift+R / Ctrl+F5)
3. Or invalidate CloudFront cache:

```bash
aws cloudfront create-invalidation \
  --distribution-id YOUR_DIST_ID \
  --paths "/*"
```

## Migration from SST

If you're migrating from an existing SST deployment:

### 1. Note your SST resource names

```bash
# Get SST outputs
npx sst deploy --dry-run
```

### 2. Export data if needed

If you have important data in SST DynamoDB tables, export it:

```bash
# Example: Export jobs table
aws dynamodb scan \
  --table-name trickle-jobs-yourstage \
  --output json > jobs-backup.json
```

### 3. Destroy SST stack

```bash
npx sst remove
```

### 4. Deploy CDK stack

```bash
cd cdk
pnpm cdk:deploy
```

### 5. Import data if needed

Use AWS CLI or DynamoDB console to import backed-up data.

## Cost Considerations

CDK vs SST costs are nearly identical since they deploy the same AWS resources:

- **Lambda**: Pay per invocation + duration
- **DynamoDB**: Pay-per-request billing
- **S3**: Storage + requests
- **CloudFront**: Data transfer + requests
- **API Gateway**: Per request

**CDK-specific costs:**
- None (CDK is just a deployment tool)

**SST-specific costs:**
- None for infrastructure, but state storage uses AWS resources

## Next Steps

1. Set up CI/CD pipeline for automated deployments
2. Configure CloudWatch alarms for monitoring
3. Implement automated backups for production data
4. Add integration tests
5. Set up staging environment

## Related Documentation

- **[README.md](./README.md)** - Project overview and quick start
- **[SPECIFICATION.md](./SPECIFICATION.md)** - Application architecture and features
- **[.github/CICD_SETUP.md](./.github/CICD_SETUP.md)** - GitHub Actions CI/CD setup
- **[cdk/README.md](./cdk/README.md)** - CDK-specific commands and structure

## Support

For issues with:
- **CDK**: https://github.com/aws/aws-cdk/issues
- **Trickle app**: [Your issue tracker]
- **AWS resources**: AWS Support Console
