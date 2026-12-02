# Read-only inventory probe. Supply credentials through the provider environment,
# never through committed variables. No managed Cloudflare resources are declared.
variable "account_id" {
  type        = string
  sensitive   = true
  nullable    = false
  description = "Explicit approved Cloudflare account; no default target."
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "Provide the approved 32-character lowercase hexadecimal account ID."
  }
}

data "cloudflare_d1_databases" "inventory" {
  account_id = var.account_id
}
