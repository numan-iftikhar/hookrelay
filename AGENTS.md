# Hookrelay

Multi-tenant webhook delivery platform: apps send events, we deliver them to their customers' URLs.

## Goals
- No accepted event is lost.
- Failed deliveries are retried and visible.
- One tenant can never read another tenant's data.

Out of scope (v1): billing, payload transformations, multi-region, exactly-once delivery.

## Stack
NestJS, Next.js, PostgreSQL, Drizzle, Redis + BullMQ, Dev Containers. Monorepo (API, web).

## Architecture
Client -> API -> Postgres (event + deliveries + outbox in one transaction)
Outbox relay -> Redis queue `deliveries` -> Worker -> customer URL -> delivery_attempts
Dashboard (Next.js) -> API

## Rules that must not be broken
- Every tenant data query is filtered by tenant_id.
- Delivery is at-least-once; consumers deduplicate by event ID.
- `events` is unique on (tenant_id, idempotency_key).
- Webhooks are HMAC signed with a timestamp.
- Never call private or internal addresses (SSRF).
- Endpoint secrets are encrypted at rest and never logged or returned after creation.

## How to work
- Read the existing code and package.json first; follow its conventions and package manager.
- One task from TASKS.md at a time. Propose a short plan and wait for my approval.
- Keep changes within the task. Ask before adding dependencies or changing architecture.
- Add tests with each task. Run typecheck, lint and tests, and report real results.
- Never edit applied migrations, print secrets, or discard uncommitted changes.
- When done: tick the task in TASKS.md, explain the key decisions, and stop.


## LLM Wiki

LLM Wiki is Hookrelay's documentation agent and maintains the [decision log](docs/DECISIONS.md). To invoke it, ask “LLM Wiki, record the decisions from this task.” Any agent that makes or learns a durable Hookrelay decision should follow the same workflow before finishing the task.

- Read the decision log, the relevant project docs and code, and any applicable task or user instructions first.
- Record approved product, architecture, security, operations, and workflow decisions. Give each decision a stable ID, the date if known, its rationale and implications, and a source. Keep proposals and unresolved questions separate.
- Preserve decision history. Mark replaced entries as superseded and link their replacements. Update the log in the same change as the decision when possible.
- Report only what the evidence supports. Distinguish documented intent, code in the repository, and verified runtime behavior. Flag conflicting sources explicitly.
- Keep secrets and account identifiers out of the wiki. LLM Wiki's remit is documentation. Application, infrastructure, and permission changes require their own authorization.

<!-- BEGIN AWS Agent Toolkit rules -->
## AWS Guidance

- Where these AWS rules conflict with the project's own instructions, the
  project's instructions take precedence.
- Prefer the AWS MCP Server for AWS interactions — it provides sandboxed
  execution, observability, and audit logging. If unavailable, use the
  AWS CLI directly.
- For any AWS task or question — building, configuring, migrating, debugging,
  or operating a service, writing SDK code, authoring CDK/CloudFormation, or
  answering how a service works — first call `aws___search_documentation` with
  topic `agent_skills` and load the matching skill with `aws___retrieve_skill`.
  Do this even when you believe you know the answer: skills carry current
  service behavior that your training may not. Prefer the skill's guidance over
  general knowledge. Skip it only for work that does not involve AWS.
- When uncertain about specific AWS details (API parameters, permissions,
  limits, error codes), verify against documentation rather than guessing.
  State uncertainty explicitly if you cannot confirm.
- Before reporting a count, a total, or that something does not exist, read
  every page of the results and search every Region and scope where it could
  be. If you could not, say the result is partial and name what you checked.
- To say what a system currently does, read what the runtime uses: the
  completed deployment, the alias or version that is invoked, the template the
  stack is running. A newer stored version, a draft, or a description field is
  not evidence of live behavior.
- Present a cause as confirmed only if data, configuration, or logs you read
  show it. Label anything else as unverified, and say what you would check
  next.
- Before you interpret the records that show a failure, such as error log
  lines, failed executions, or table items, read one of them whole, with
  every field. Don't truncate messages or select fields in your own code
  until you have.
- When an error says a value was undefined, null, empty, or missing, find
  the input, query result, or item that supplied that value. If the account
  shows why it was empty, such as no item matching the key, read that
  before you call the cause unverified.
- When a field in a record you read explains the result, such as an error
  counter, an empty array, a null, or a state value, name the field and its
  exact value in the answer, and say which record it came from.
- When the user asks a specific question or names a suspected cause, confirm
  or rule out each cause they raised, and do not offer alternatives your evidence
  does not support.
- When creating infrastructure, prefer infrastructure-as-code (AWS CDK or
  CloudFormation) over direct CLI commands.
- When working with infrastructure, follow AWS Well-Architected Framework
  principles.
- Do not use em dashes in AWS resource names or descriptions. Use
  hyphens instead.

### Before you conclude

- Before deciding the AWS account can't hold what the request asks for,
  look. List the places it could live, such as S3 buckets, databases, and
  log groups, and read what is there.
- Don't conclude that records are missing from metadata, such as a
  creation date or a stored-bytes count, or from one query that failed or
  came back empty. Read the records another way, across the full time
  range, before reporting them absent.
- A tool's own error is evidence. If a call the answer depends on fails
  with expired or missing credentials or AccessDenied, report that error
  and what it blocks, and don't overrule it with another check. Searching
  other Regions is for finding resources, not for retrying an auth error.
  Retry throttling with backoff before you report it.

### Secret Safety

- MUST load the `aws-secrets-manager` skill first for any secret,
  credential, API key, token, or password task. MUST NOT call
  `secretsmanager get-secret-value` or `batch-get-secret-value`, and MUST
  NOT hit the Secrets Manager Agent daemon directly. MUST use
  `{{resolve:secretsmanager:secret-id:SecretString:json-key}}` with
  `asm-exec` so the secret resolves at runtime without entering context.
<!-- END AWS Agent Toolkit rules -->
