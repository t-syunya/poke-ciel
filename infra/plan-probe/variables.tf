# Plan-only spike. Never supply real application secrets to this configuration.
variable "account_id" {
  type      = string
  sensitive = true
  nullable  = false
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "Provide the explicitly approved account ID."
  }
}
