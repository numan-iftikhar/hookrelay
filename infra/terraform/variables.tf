variable "region" {
  type        = string
  description = "AWS region for this environment."
  default     = "us-east-1"
}

variable "environment" {
  type        = string
  description = "Testing uses CloudFront and a private ALB. Production uses a custom domain and a public HTTPS ALB."
  default     = "testing"

  validation {
    condition     = contains(["testing", "production"], var.environment)
    error_message = "Select testing or production."
  }
}

variable "domain" {
  type        = string
  description = "Production public Route 53 zone name without a trailing dot. Omit for testing."
  default     = null

  validation {
    condition     = var.environment == "testing" ? var.domain == null : can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.domain))
    error_message = "For production use a lowercase public domain without a trailing dot. Leave domain unset for testing."
  }
}

variable "hosted_zone_id" {
  type        = string
  description = "Production public Route 53 hosted zone ID. Omit for testing."
  default     = null

  validation {
    condition     = var.environment == "testing" ? var.hosted_zone_id == null : can(regex("^Z[A-Z0-9]+$", var.hosted_zone_id))
    error_message = "Provide a Route 53 hosted zone ID beginning with Z for production. Leave it unset for testing."
  }
}

variable "github_repository" {
  type        = string
  description = "GitHub repository in owner/repository form."
  default     = "numan-iftikhar/hookrelay"

  validation {
    condition     = can(regex("^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$", var.github_repository))
    error_message = "Use owner/repository for the GitHub repository."
  }
}

variable "github_repository_ids" {
  type = object({
    owner      = string
    repository = string
  })
  description = "GitHub owner and repository IDs for repositories using immutable OIDC subjects. Leave null for the legacy format."
  default     = null

  validation {
    condition = var.github_repository_ids == null ? true : alltrue([
      can(regex("^[0-9]+$", var.github_repository_ids.owner)),
      can(regex("^[0-9]+$", var.github_repository_ids.repository)),
    ])
    error_message = "GitHub owner and repository IDs must contain digits only."
  }
}

variable "github_oidc_provider_arn" {
  type        = string
  description = "Existing account-level GitHub OIDC provider to reuse, or null to manage one here."
  default     = null
}

variable "db_password_version" {
  type        = number
  description = "Change only during a planned DB password rotation and restart of database consumers."
  default     = 1

  validation {
    condition     = var.db_password_version >= 1 && floor(var.db_password_version) == var.db_password_version
    error_message = "Use a positive whole number for the DB password version."
  }
}
