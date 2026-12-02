variable "environment" {
  type = string
  validation {
    condition     = contains(["development", "staging", "production"], var.environment)
    error_message = "Select an explicit environment."
  }
}
locals {
  env = jsondecode(file("${path.module}/../../infra/spike/environments.json"))[var.environment]
}
resource "cloudflare_d1_database" "db" {
  account_id = var.account_id
  name       = local.env.database
  lifecycle { prevent_destroy = true }
}
resource "cloudflare_r2_bucket" "bucket" {
  account_id = var.account_id
  name       = local.env.bucket
  lifecycle { prevent_destroy = true }
}
resource "cloudflare_workers_script" "worker" {
  account_id  = var.account_id
  script_name = local.env.worker
  main_module = "worker.js"
  content     = "export default { fetch() { return new Response('probe') } }"
  bindings = concat([
    { name = local.env.bindings.database, type = "d1", id = cloudflare_d1_database.db.id },
    { name = local.env.bindings.bucket, type = "r2_bucket", bucket_name = cloudflare_r2_bucket.bucket.name }
  ], [for name in local.env.secrets : { name = name, type = "secret_text", text = "synthetic-plan-only" }])
  lifecycle { prevent_destroy = true }
}
