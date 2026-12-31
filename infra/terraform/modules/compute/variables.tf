variable "name" {
  type = string
}

variable "region" {
  type = string
}

variable "public_subnet_ids" {
  type = list(string)
}

variable "security_groups" {
  type = map(string)
}

variable "target_groups" {
  type = map(string)
}

variable "database" {
  type = object({
    host       = string
    port       = number
    name       = string
    secret_arn = string
  })
}

variable "redis" {
  type = object({
    host = string
    port = number
  })
}

variable "key_secret_arn" {
  type = string
}

variable "api_url" {
  type = string
}
