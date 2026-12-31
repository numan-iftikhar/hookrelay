variable "name" {
  type = string
}

variable "github_repository" {
  type = string
}

variable "github_oidc_provider_arn" {
  type    = string
  default = null
}

variable "repository_arns" {
  type = list(string)
}

variable "execution_and_task_roles" {
  type = list(string)
}

variable "cluster_arn" {
  type = string
}

variable "service_arns" {
  type = list(string)
}

variable "release_config_arn" {
  type = string
}

variable "github_environment" {
  type = string
}
