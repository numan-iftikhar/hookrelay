# Hookrelay decision log

LLM Wiki maintains this log. It starts with the decisions recoverable from the repository and the AWS Toolkit setup conversation. Original dates are omitted where the source does not establish them. Decisions describe agreed behavior or documented choices. Deployment and verification claims require separate evidence.

## Product and architecture

| ID | Decision | Reason and implications | Source |
| --- | --- | --- | --- |
| HR-001 | Build a multi-tenant webhook delivery platform for v1. Defer billing, custom payload transformations, multi-region operation, and exactly-once delivery. | Prioritize durable event intake, visible retries, and tenant isolation. | [Project brief](PROJECT.md) |
| HR-002 | Use a pnpm monorepo with a NestJS API and worker, Next.js dashboard, PostgreSQL with Drizzle, and Redis with BullMQ. Use Dev Containers for local development. | PostgreSQL holds durable state, and Redis schedules delivery work. | [Project brief](PROJECT.md), [README](../README.md#architecture) |
| HR-003 | Insert the event, its deliveries, and the outbox rows in one PostgreSQL transaction before accepting the event. Relay committed rows to the BullMQ `deliveries` queue with the outbox ID as the job ID. | Avoid a PostgreSQL and Redis dual write during request handling. | [README](../README.md#architecture), [outbox relay](../apps/api/src/relay/outbox-relay.service.ts) |
| HR-004 | Deliver at least once and send a stable `X-Hookrelay-Event-Id` for consumer deduplication. | Retries and recovery can send an event more than once. | [README](../README.md#key-guarantees) |
| HR-005 | Scope idempotency keys to the tenant. A repeat with the same body returns the original event ID, while a different body returns `409`. | Tenants can reuse the same key independently, and a conflicting request cannot overwrite the first event. | [README](../README.md#key-guarantees), [database schema](../apps/api/src/db/schema.ts) |

## Security and delivery

| ID | Decision | Reason and implications | Source |
| --- | --- | --- | --- |
| HR-006 | Authenticate tenant API requests with bearer API keys, store hashes, and scope tenant data access by tenant ID. | Keep tenant data isolated and avoid storing reusable API keys in the tenant table. | [Project brief](PROJECT.md#data-model), [README](../README.md#api-endpoints), [API key code](../apps/api/src/auth/api-key.ts) |
| HR-007 | Encrypt endpoint signing secrets at rest with AES-256-GCM and return the secret only on endpoint creation. | The worker needs recoverable secrets to sign requests. Later reads and logs must omit them. | [README](../README.md#key-guarantees), [secret handling](../apps/api/src/endpoints/secret.ts) |
| HR-008 | Sign `${timestamp}.${body}` with HMAC-SHA256 and include the timestamp and signature in `X-Hookrelay-Signature`. | Receivers can verify the body and enforce a replay window. | [README](../README.md#verifying-webhook-signatures), [signing code](../apps/api/src/worker/signing.ts) |
| HR-009 | Require public HTTPS destinations, reject URL credentials and redirects, and validate the destination IP at connection time, including IP literals. Keep the private-target override unavailable in production. | Prevent webhook delivery from reaching private or internal addresses, including after DNS changes. | [README](../README.md#key-guarantees), [deployment guide](DEPLOYMENT.md#first-deploy-checklist), [HTTP client](../apps/api/src/worker/http-client.ts) |
| HR-010 | Set a 10-second default request timeout, skip disabled endpoints, and record delivery attempts. Retry with exponential backoff and jitter up to a configured cap. | Bound worker time and make failures visible while giving transient errors time to clear. | [Tasks](../TASKS.md), [deployment defaults](DEPLOYMENT.md#worker), [retry code](../apps/api/src/worker/retry.ts) |
| HR-011 | Keep a dead-letter status, allow tenant-scoped replay for failed or dead deliveries, and sweep stuck or overdue deliveries into new outbox rows. | Recover from transient service failures and queue loss, and let tenants retry eligible deliveries. | [Tasks](../TASKS.md), [README](../README.md#api-endpoints), [sweeper](../apps/api/src/worker/delivery-sweeper.service.ts) |
| HR-012 | Rate-limit ingestion and delivery per tenant. | Keep one tenant from starving others. | [Tasks](../TASKS.md), [deployment defaults](DEPLOYMENT.md#environment-variables) |
| HR-013 | Use an HttpOnly dashboard session cookie and a server-side API proxy. | Keep the API key out of browser JavaScript. | [README](../README.md#architecture), [dashboard login route](../apps/web/src/app/api/auth/login/route.ts) |

## Operations and project workflow

| ID | Decision | Reason and implications | Source |
| --- | --- | --- | --- |
| HR-014 | Superseded for production by HR-024. Document Railway as the deployment target with separate API, worker, dashboard, PostgreSQL, and Redis services. Enable Redis AOF, run migrations before serving traffic, and give the dedicated worker ownership of delivery and sweeping in that layout. | Separate request handling from background work and make the deployment repeatable. The guide establishes the intended layout, not a live deployment. | [Deployment guide](DEPLOYMENT.md) |
| HR-015 | Use structured logs, health probes, Prometheus metrics, and tracing for operations. Keep readiness dependent on PostgreSQL and Redis. | Distinguish process liveness from dependency readiness and make failures observable. | [Tasks](../TASKS.md), [README](../README.md#api-endpoints) |
| HR-016 | Run type checks, lint, tests with PostgreSQL and Redis, and build in CI. Cover tenant isolation and recovery in integration tests. | Protect delivery and security guarantees across changes. | [Tasks](../TASKS.md), [CI workflow](../.github/workflows/ci.yml) |
| HR-017 | Keep load-test commands and measured results in the README. Label the existing measurements as local and ingestion only. | Keep performance claims tied to the workload that was measured. External delivery throughput remains a separate measurement. | [README load test](../README.md#load-test) |
| HR-018 | Follow the existing project conventions. Get approval for task plans in `TASKS.md`, dependencies, and architecture changes. Never edit applied migrations or discard uncommitted changes. | Keep work reviewable and preserve developer and database state. | [Agent instructions](../AGENTS.md#how-to-work) |
| HR-019 | Use `AGENTS.md` to define LLM Wiki as the project’s documentation agent and this file as its decision log. | Give people and future agents one place to find decisions and their evidence. | [LLM Wiki instructions](../AGENTS.md#llm-wiki), project owner request |

## AWS Toolkit and authentication

| ID | Decision | Reason and implications | Source |
| --- | --- | --- | --- |
| HR-020 | Use the personal AWS account with browser-based `aws login` for the `hookrelay` profile in `us-east-1`. | This keeps the current Free Plan path and uses temporary AWS credentials. IAM Identity Center was discussed but is not configured. | AWS Toolkit setup conversation, project owner approval |
| HR-021 | Use the official AWS MCP proxy in Codex with `AWS_MCP_PROXY_PROFILES=hookrelay` and `us-east-1`. Install the 26 default AWS skills for Codex and keep automatic skill updates off. | The MCP proxy reuses the profile for signed requests. The MCP entry is local to the Codex user configuration, and the skills are installed in the user directory. | AWS Toolkit setup and local verification |
| HR-022 | Keep the current root sign-in temporarily, as explicitly approved by the project owner. | This records the current local identity choice. A durable non-root identity has not been selected. Never record credentials, account IDs, or identity ARNs in this log. | Project owner’s “root user will be fine for now” reply |
| HR-023 | Preserve Hookrelay’s existing instructions and add the official AWS guidance as a marked block in `AGENTS.md`. | AWS instructions are available alongside the project’s own rules. The Toolkit setup itself did not select the application host. The later AWS production decision is recorded in HR-024. | [AWS guidance](../AGENTS.md#aws-guidance), AWS Toolkit setup conversation |

## AWS production deployment

| ID | Decision | Reason and implications | Source |
| --- | --- | --- | --- |
| HR-024 | Use a TypeScript CDK production stack in `infra/` for AWS us-east-1. Use three separate Linux ARM64 ECS Fargate services at 0.25 vCPU, 512 MiB and one running task each, with the outbox relay in the API. | Supersedes HR-014 for production. HR-029 replaces CDK as the selected provisioner. The single-task configuration prioritizes low cost over redundancy. | Project owner request, [AWS runbook](AWS-DEPLOYMENT.md) |
| HR-025 | Use an HTTPS-only ALB with ACM and separate API and dashboard hostnames. Give tasks public IPs in public subnets with no NAT Gateway. Put the database and Redis in isolated subnets with access scoped by task security group. | The dashboard and API can use overlapping application paths. Only the ALB can reach the API and web task ports. The worker and migration task accept no inbound traffic. | Project owner request, [CDK stack](../infra/production-stack.ts) |
| HR-026 | Use encrypted Single-AZ RDS PostgreSQL `db.t4g.micro`, a node-based ElastiCache Redis OSS `cache.t4g.micro` with `noeviction`, and TLS for both connections. Inject database credentials and `SECRET_ENCRYPTION_KEY` from Secrets Manager. | Enforce TLS and limit network access while keeping the starting footprint small. Keep worker SSRF protections and an empty worker task IAM role. | Project owner request, [AWS runbook](AWS-DEPLOYMENT.md#database-and-redis-configuration) |
| HR-027 | Use ECR, seven-day CloudWatch log retention, and a manual GitHub Actions release using OIDC. Require a successful one-off migration task before any service update. | Avoid static AWS keys and ensure schema changes are applied before starting the new images. | Project owner request, [release workflow](../.github/workflows/deploy-aws.yml) |
| HR-028 | Review synth, diff and monthly cost before deployment. Require explicit approval for CDK deploy and destroy, delete stack-owned data and logs on destroy, then report any billable leftovers. Use example DNS values for review. | Keep cloud changes reviewable and teardown costs visible. Choose a real public hosted zone before deployment. | Project owner request, [AWS runbook](AWS-DEPLOYMENT.md#destroy-and-residual-cost-report) |
| HR-029 | Provision AWS production infrastructure with Terraform in `infra/terraform/`, using modules for networking, data, ingress, compute, and release permissions. Keep application deployment in the separate GitHub Actions workflow. | Terraform owns the resources and publishes release identifiers to one SSM parameter. The workflow owns the active ECS revisions and task counts and requires a successful migration before updating services. The prior CDK option remains available for reference. | Project owner request, [Terraform runbook](../infra/terraform/README.md) |
| HR-030 | For testing, use public HTTPS on the default CloudFront hostname and private HTTP from the CloudFront VPC origin to an internal ALB. Route the API under `/hookrelay-api`. Keep production on the custom-domain HTTPS ALB path. | Testing needs no domain or custom certificate. Use a separate Terraform state, GitHub environment, and release configuration so testing and production cannot overwrite each other. | Project owner approval, [Terraform runbook](../infra/terraform/README.md) |
| HR-031 | Store the testing Terraform state in `s3://hookrelay-testing-tfstate-1pkxnuws7l/hookrelay/testing/terraform.tfstate` with S3 lockfiles. | Keep testing state outside the application stack. The bucket uses S3 managed encryption, versioning, blocked public access, bucket owner enforcement, and a TLS-only policy. | Project owner request, verified AWS settings and state-backed Terraform plan |
| HR-032 | Match the GitHub testing release role to the immutable GitHub OIDC subject for this repository and environment. | GitHub includes the owner and repository IDs in the subject. The role still uses an exact equality check and GitHub restricts the testing environment to main. | Approved Terraform role update and successful GitHub OIDC authentication |
| HR-033 | Install a UUIDv7 compatibility function before running the existing schema migration on PostgreSQL 17, and use native UUIDv7 on PostgreSQL 18 and newer. | The application keeps its UUIDv7 defaults and preserves the original migration file. Local migration replay passed on both versions. | [Migration runner](../apps/api/src/db/migrate.ts), successful AWS migration task |
| HR-034 | Allow testing releases to resume with an existing immutable ECR image tag. Keep the migration gate and check the exact ECS deployment revision after the service waiter exits. | Resume can reuse images and skip services that already run the requested digest. The rollout status may lag the ECS waiter's initial success. | [Testing workflow](../.github/workflows/deploy-aws.yml), [release script](../infra/release.sh) |

## Verification and open questions

- The approved S3-backed testing plan applied successfully with 95 resources added. CloudFront reports the [testing dashboard](https://d9o4frk8w800h.cloudfront.net) deployed with public HTTPS. The API base URL is [the same hostname under `/hookrelay-api`](https://d9o4frk8w800h.cloudfront.net/hookrelay-api). Application images and ECS task startup are handled by the separate GitHub Actions release.

- AWS setup verification succeeded with `aws sts get-caller-identity --profile hookrelay`. The authenticated AWS MCP connection discovered eight tools and successfully called `list_regions`.
- AWS is the selected production target. Terraform is the active provisioner for testing. The production environment has yet to be provisioned or verified.
- [The project overview](PROJECT.md#progress) and [the task checklist](../TASKS.md) disagree on some milestone status. Consult the current code and verification evidence before reporting completion.

## How to add an entry

Use the next unused `HR-` ID. Include the date when known, the decision, the reason and implications, and a repository link or a brief attribution to the person who approved it. Record alternatives when the source describes them. Keep proposals and unresolved questions separate from accepted decisions. When a decision changes, retain the prior entry, mark it superseded, and link the replacement ID.
