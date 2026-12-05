# New product environments only. Never import or apply against the spike/main DB.
# Separate state per environment is mandatory; init/plan/apply are operator actions.
terraform {
  required_version = "= 1.13.5"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 5.29.0"
    }
  }
}

variable "account_id" {
  type      = string
  sensitive = true
  nullable  = false
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "An explicitly approved Cloudflare account ID is required."
  }
}

variable "environment" {
  type     = string
  nullable = false
  validation {
    condition     = contains(["development", "staging", "production"], var.environment)
    error_message = "Select an explicit isolated environment."
  }
}

locals {
  prefix = "poke-ciel-${var.environment}-product"
}

resource "terraform_data" "environment_guard" {
  input = var.environment
  lifecycle {
    precondition {
      condition     = terraform.workspace == var.environment
      error_message = "Use the matching named workspace; default/shared state is forbidden."
    }
  }
}

resource "cloudflare_d1_database" "resources" {
  depends_on = [terraform_data.environment_guard]
  account_id = var.account_id
  name       = "${local.prefix}-db"
  lifecycle { prevent_destroy = true }
}

# No public domain, r2.dev access, lifecycle expiry, or temporary data here.
resource "cloudflare_r2_bucket" "data" {
  depends_on = [terraform_data.environment_guard]
  account_id = var.account_id
  name       = "${local.prefix}-data"
  lifecycle { prevent_destroy = true }
}

# Long-term backups only. Observations/inference/meta are prohibited in both
# this bucket and D1 (including its Time Travel history).
resource "cloudflare_r2_bucket" "backup" {
  depends_on = [terraform_data.environment_guard]
  account_id = var.account_id
  name       = "${local.prefix}-backup"
  lifecycle { prevent_destroy = true }
}

output "worker_bindings" {
  value = {
    environment = var.environment
    worker      = local.prefix
    database_id = cloudflare_d1_database.resources.id
    data_bucket = cloudflare_r2_bucket.data.name
    backup      = cloudflare_r2_bucket.backup.name
  }
}
