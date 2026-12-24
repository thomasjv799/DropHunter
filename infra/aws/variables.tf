# infra/deploy supplies these. None of them is a secret, and no secret belongs here.

variable "name" {
  type        = string
  description = "Prefix for every resource name."
  default     = "drophunter"
}

variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "certificate_arn" {
  type        = string
  description = "Issued ACM certificate for the dashboard host name, in the same region. DNS is managed by you."

  validation {
    condition     = can(regex("^arn:aws[a-z-]*:acm:", var.certificate_arn))
    error_message = "certificate_arn must be an ACM certificate ARN."
  }
}

variable "image_tag" {
  type        = string
  description = "Git commit SHA of the images to run."
}

variable "secret_version_id" {
  type        = string
  description = "Version of the settings secret that tasks read. A new version rolls the services."
  default     = ""
}

variable "web_secret_keys" {
  type        = list(string)
  description = "Names (not values) of the settings the web container receives."
}

variable "bot_secret_keys" {
  type        = list(string)
  description = "Names (not values) of the settings the bot container receives."
  default     = []
}

variable "enable_bot" {
  type    = bool
  default = false
}

variable "log_retention_days" {
  type    = number
  default = 30
}
