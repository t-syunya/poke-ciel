# Offline contract only: no Cloudflare provider or remote resource creation.
terraform {
  required_version = "= 1.13.5"
}

variable "environment" {
  type        = string
  description = "Explicit environment; no implicit production target."
  validation {
    condition     = contains(["development", "staging", "production"], var.environment)
    error_message = "Select development, staging or production explicitly."
  }
}

locals {
  environments = jsondecode(file("${path.module}/environments.json"))
  selected     = local.environments[var.environment]
}

# Built-in resource: local non-secret contract, not Cloudflare provisioning.
resource "terraform_data" "environment_contract" {
  input = local.selected
}

output "environment_contract" {
  value = terraform_data.environment_contract.input
}
