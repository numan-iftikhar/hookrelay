# Hookrelay on AWS

Use the [Terraform provisioning runbook](../infra/terraform/README.md) for the selected provisioning workflow. This document describes the original CDK option and the shared deployment architecture. Choose only one provisioner for a given AWS environment. Domainless testing uses the default CloudFront HTTPS hostname and a private ALB.

The TypeScript CDK app in [infra](../infra/) targets us-east-1. The dashboard uses `hookrelay.<zone>` and the public webhook API uses `api.hookrelay.<zone>`. ACM validates both names in an existing public Route 53 hosted zone. The ALB has one HTTPS listener. The web task connects to the API through that listener. The API and web tasks accept requests from the ALB, and the worker and migration tasks accept no inbound traffic.

API, worker, and web run as separate Linux ARM64 Fargate services on 0.25 vCPU and 512 MiB per task. The API runs the outbox relay, and the worker runs delivery and the sweeper. The two public subnets assign public IPv4 addresses to tasks so they can pull images and reach dependencies without NAT. RDS and ElastiCache use isolated subnets and permit only their designated task security groups. Redis uses one Redis OSS 7.1 node, TLS required, and `noeviction`. RDS uses a Single-AZ PostgreSQL 17 `db.t4g.micro`, 20 GB encrypted gp3 storage, and `rds.force_ssl=1`. A single database, cache node, and task per service are availability tradeoffs.

## Review

From `infra/`:

```sh
npm ci
npm run typecheck
npm run cdk -- synth --strict -c review=true
npm run cdk -- diff --method=template --profile hookrelay -c review=true
```

Review mode uses `example.com` and a dummy zone ID. The CloudFormation template fails a rule if anyone tries to deploy it. With real inputs, replace `-c review=true` with `-c domain=YOUR_PUBLIC_ZONE -c hostedZoneId=YOUR_ZONE_ID`. If the account already has the GitHub Actions OIDC provider, also pass `-c githubOidcProviderArn=YOUR_PROVIDER_ARN`. The stack manages the provider only when it creates it. The stack uses no CDK file or image assets and requires no toolkit bootstrap. The workflow builds images directly into the stack's ECR repositories.

Treat service eligibility and credits under the AWS Free Plan separately from the public list-price estimate. Confirm account eligibility before authorizing deployment, along with the hosted zone, GitHub production environment and expected request volume.

## Deploy and release

Infrastructure deployment or destruction requires explicit approval. Use the reviewed real context consistently for CDK commands. Keep the GitHub `production` environment restricted to `main`, enable required reviewers where available, and set its `AWS_RELEASE_ROLE_ARN` variable from the `ReleaseRoleArn` stack output. The role trusts only this repository's production environment with the AWS STS audience and uses short-lived OIDC credentials. The workflow remains manual.

The first infrastructure deployment creates three ECS services at zero tasks to avoid starting application code before the schema exists. A manually dispatched **Release Hookrelay to AWS** workflow builds immutable ARM64 images, registers a dedicated migration task, and runs it with the API image. It checks the migration container's exit code before registering or updating the service revisions. Subsequent releases run the same migration gate. Each service is set to one running task, and the workflow checks that the requested revision stabilized. The rolling update may briefly run two tasks for a service.

CDK owns the network, cluster, service configuration, and the base task definitions. The release workflow owns the active task revisions and desired count. A CDK change affecting service task definitions or service state can reset those properties to the bootstrap values. Review these changes separately and coordinate an approved release using the new base definitions. Apply migrations that are compatible with the currently running code, since it remains active while the migration runs. A failure during service rollout can leave earlier services on their new revisions even if a later service rolls back.

## Database and Redis configuration

Local `DATABASE_URL` and `REDIS_URL` continue to work. On ECS, PostgreSQL uses `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` and `DB_TLS=true`. The API image trusts the Amazon RDS public CA bundle and verifies the endpoint certificate. Redis uses `REDIS_HOST`, `REDIS_PORT` and `REDIS_TLS=true`, and verifies the server certificate and hostname. For Redis URL configuration, use `rediss://` to enable TLS.

ECS injects database credentials and the endpoint encryption key from Secrets Manager. The worker task role has no AWS permissions. Its execution role reads the two task secrets, pulls the image, and writes its own log streams. The migration task reads only the database secret. The endpoint encryption key protects stored customer secrets, so changing it requires a separate re-encryption plan. A database password change requires restarting consumers to reload their injected values. All four task log groups use seven-day retention.

## Destroy and residual cost report

Before the approved destroy, capture physical resource IDs from CloudFormation. Then use the explicitly approved `cdk destroy` command for the stack and run the read-only audit.

```sh
bash infra/audit-destroy.sh capture /tmp/hookrelay-aws-inventory.json
# Run cdk destroy with the real context only after explicit approval.
bash infra/audit-destroy.sh report /tmp/hookrelay-aws-inventory.json
```

Report the returned resource IDs and any failed checks. Investigate any remaining ECS tasks, load balancer, snapshots, log groups, secrets, or image repositories before calling teardown complete. The stack deletes RDS without a final snapshot, deletes automated backups, and removes the Redis replication group, ECR repositories and images, and CloudWatch log groups. Account service-linked roles and CI-created ECS task definition revisions can remain and do not themselves incur charges. The pre-existing hosted zone and domain registration are outside the stack and can still incur costs. Inspect the existing hosted zone for ACM validation CNAME records if you are retiring the names permanently.
