variable "name" {
  type = string
}

variable "subnet_ids" {
  type = list(string)
}

variable "database_group_id" {
  type = string
}

variable "redis_group_id" {
  type = string
}

variable "db_password_version" {
  type = number
}
