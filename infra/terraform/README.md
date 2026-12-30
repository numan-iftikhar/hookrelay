# Provision Hookrelay with Terraform

Testing is the default. It uses one AWS assigned `*.cloudfront.net` hostname and requires no purchased domain, public hosted zone, or custom certificate. Terraform provisions the AWS infrastructure. The separate GitHub Actions workflow releases the application images.

| Environment | Public entry point | Origin | Dashboard and API |
| --- | --- | --- | --- |
| `testing` | CloudFront, HTTPS only | CloudFront VPC origin to a private ALB over HTTP | Dashboard on the default CloudFront hostname, API under `/hookrelay-api` on the same hostname |
| `production` | Public ALB, HTTPS only with an ACM certificate | ECS IP target groups | Dashboard at `hookrelay.<zone>`, API at `api.hookrelay.<zone>` |

Testing puts the ALB in dedicated private subnets and limits ingress to the CloudFront managed prefix list. CloudFront forwards authentication headers, cookies, and query strings, with caching disabled. The API behavior removes `/hookrelay-api` before sending a request to NestJS. For example, a viewer's `POST /hookrelay-api/events` reaches the API as `POST /events`. Keep the public prefix when configuring API clients.

The two environments use separate resource names, SSM configuration paths, GitHub environments, and backend state keys. Use separate Terraform working directories or reinitialize with the appropriate backend configuration before switching environments. Use only one provisioner per environment. Terraform does not adopt resources created by the original CDK implementation automatically.

## Review and provision the testing infrastructure

Use Terraform 1.11 or newer, the `hookrelay` AWS profile, and an existing private S3 state bucket. Keep the state bucket outside the application stack with versioning, encryption, public access blocked, and TLS enforced. The backend uses S3 lockfiles. Set `github_oidc_provider_arn` if the account already has a GitHub Actions OIDC provider. Keep `github_repository_ids` set for this repository so the release role matches GitHub’s immutable OIDC subject. When provisioning both environments in one account, reuse the same provider and retain the state that owns it until neither environment needs it.

```sh
cd infra/terraform
cp backend.tfbackend.example testing.tfbackend
cp terraform.tfvars.example terraform.tfvars
# Edit testing.tfbackend to use the real state bucket.
export AWS_PROFILE=hookrelay
terraform init -backend-config=testing.tfbackend
terraform fmt -check -recursive
terraform validate
terraform plan -out=testing.tfplan
terraform show -no-color testing.tfplan
```

Review the actual state-backed plan and obtain explicit approval before applying it. A fresh-state review plan demonstrates the proposed resources but does not inspect a real state bucket. The hostname will appear in `web_url` after apply. Use `api_url` as the API base URL. AWS needs time to provision the VPC origin and distribute the CloudFront configuration. Billing-plan eligibility and live application behavior can only be confirmed separately from an offline or read-only plan.

For production, use `production.tfvars.example` with an actual public zone and zone ID, and a separate state key such as `hookrelay/production/terraform.tfstate`. Never switch the testing state itself to production.

## Release application images separately

Configure the repository's protected `testing` GitHub environment, restricted to `main`. The workflow accepts `testing` and `production` as dispatch inputs and uses credentials from the selected environment.

| GitHub variable | Value |
| --- | --- |
| `AWS_RELEASE_ROLE_ARN` | `terraform output -raw release_role_arn` |
| `AWS_RELEASE_CONFIG_PARAMETER` | `terraform output -raw release_config_parameter` |
| `AWS_RELEASE_REGION` | Provisioning region if different from `us-east-1`. |

Manually dispatch [Release Hookrelay to AWS](../../.github/workflows/deploy-aws.yml) with the matching environment. The OIDC role can read the non-secret release configuration from SSM. It has no Terraform state access. ECS services start at zero tasks. After pushing ARM64 images and running the one-off migration to completion, the workflow sets one task per service and verifies that the requested revisions stabilize. Terraform owns the base definitions. The release workflow owns the active revisions and task counts.

After a testing release, open `web_url`, call `<api_url>/health/ready`, and send a test webhook through the API. PostgreSQL and Redis remain on isolated subnets with TLS. The database password and endpoint encryption key are provisioned without storing their values in Terraform state or plans. Change `db_password_version` only with a planned restart, and coordinate data re-encryption before replacing the endpoint key.

## Tear down after explicit approval

Capture the resource identifiers before destruction so the report can detect CloudFront distributions, snapshots, and other resources that might survive state removal. From the repository root:

```sh
bash infra/audit-destroy.sh capture-terraform /tmp/hookrelay-terraform-inventory.json
# Run terraform destroy only with explicit approval.
bash infra/audit-destroy.sh report /tmp/hookrelay-terraform-inventory.json
```

The stack removes its own distribution, ECR images, log groups, and data services without final snapshots. The external Terraform state bucket and any pre-existing DNS or shared GitHub provider are managed separately. Inspect the audit results after teardown.
