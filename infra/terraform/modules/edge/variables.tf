variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "public_subnet_ids" {
  type = list(string)
}

variable "security_group_id" {
  type = string
}

variable "hosted_zone_id" {
  type = string
}

variable "api_host" {
  type = string
}

variable "web_host" {
  type = string
}
