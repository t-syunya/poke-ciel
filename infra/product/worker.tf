# Terraform owns this Worker's code, assets and non-secret bindings. Do not also
# deploy it with Wrangler. Secret values are provisioned separately after review.
variable "worker_bundle" {
  type        = string
  nullable    = false
  description = "Absolute path to the reviewed, single-file ESM Worker bundle."
  validation {
    condition     = startswith(var.worker_bundle, "/") && fileexists(var.worker_bundle)
    error_message = "An existing absolute bundle path is required."
  }
}

variable "worker_bundle_sha256" {
  type     = string
  nullable = false
  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.worker_bundle_sha256))
    error_message = "Provide the reviewed bundle's SHA-256."
  }
}

variable "assets_directory" {
  type        = string
  nullable    = false
  description = "Absolute path to the reviewed PWA build, without private data."
  validation {
    condition = startswith(var.assets_directory, "/") && alltrue([
      for name in ["index.html", "sw.js", "manifest.webmanifest"] :
      fileexists("${var.assets_directory}/${name}")
    ])
    error_message = "A complete built PWA directory is required."
  }
}

variable "origin" {
  type     = string
  nullable = false
  validation {
    condition     = can(regex("^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$", var.origin))
    error_message = "Provide an explicit HTTPS origin without a path, query or credentials."
  }
}

variable "oauth_client_ids" {
  type = object({
    discord = string
    google  = string
  })
  nullable = false
  validation {
    condition     = try(alltrue([for id in [var.oauth_client_ids.discord, var.oauth_client_ids.google] : length(trimspace(id)) > 0]), false)
    error_message = "Both public OAuth client IDs are required; never supply client secrets."
  }
}

variable "database_maintenance" {
  type        = bool
  nullable    = false
  default     = false
  description = "Reject new API and scheduled storage work; does not drain old Worker versions."
}

# Opt-in only: staging a release never authorizes applying this schedule.
variable "database_backup" {
  type = object({
    cron          = string
    retention_ms  = string
    prune_expired = bool
  })
  default = null
  validation {
    condition = var.database_backup == null ? true : try(
      can(regex("^([0-9]|[1-5][0-9]) ([0-9]|1[0-9]|2[0-3]) \\* \\* \\*$", var.database_backup.cron)) &&
      can(regex("^[1-9][0-9]*$", var.database_backup.retention_ms)) &&
      tonumber(var.database_backup.retention_ms) <= 9007199254740991 &&
      var.database_backup.prune_expired != null,
      false
    )
    error_message = "Provide an explicit daily UTC schedule, positive safe-integer retention in milliseconds and pruning choice."
  }
}

locals {
  # Also changes the upload when bytes change at an otherwise unchanged path.
  assets_hash = sha256(jsonencode({
    for name in sort(tolist(fileset(var.assets_directory, "**"))) :
    name => filesha256("${var.assets_directory}/${name}")
  }))
}

resource "cloudflare_workers_script" "product" {
  depends_on          = [terraform_data.environment_guard]
  account_id          = var.account_id
  script_name         = local.prefix
  main_module         = "worker.js"
  content_file        = var.worker_bundle
  content_sha256      = var.worker_bundle_sha256
  compatibility_date  = "2026-07-30"
  compatibility_flags = ["nodejs_compat"]
  # Preserve secrets supplied outside Terraform, never write them into state.
  keep_bindings = ["secret_text"]
  bindings = concat([
    { name = "DB", type = "d1", id = cloudflare_d1_database.resources.id },
    { name = "DATA", type = "r2_bucket", bucket_name = cloudflare_r2_bucket.data.name },
    { name = "ASSETS", type = "assets" },
    { name = "ORIGIN", type = "plain_text", text = var.origin },
    { name = "DISCORD_CLIENT_ID", type = "plain_text", text = var.oauth_client_ids.discord },
    { name = "GOOGLE_CLIENT_ID", type = "plain_text", text = var.oauth_client_ids.google }
    ], var.database_maintenance ? [
    { name = "DATABASE_MAINTENANCE", type = "plain_text", text = "true" }
    ] : [], var.database_backup == null ? [] : [
    { name = "BACKUP", type = "r2_bucket", bucket_name = cloudflare_r2_bucket.backup.name },
    { name = "DATABASE_BACKUP_CRON", type = "plain_text", text = var.database_backup.cron },
    { name = "BACKUP_RETENTION_MS", type = "plain_text", text = var.database_backup.retention_ms },
    { name = "BACKUP_PRUNE_EXPIRED", type = "plain_text", text = tostring(var.database_backup.prune_expired) }
  ])
  assets = {
    directory = var.assets_directory
    config = {
      not_found_handling = "single-page-application"
      run_worker_first   = ["/api", "/api/*"]
    }
  }
  annotations = {
    workers_message = "bundle:${var.worker_bundle_sha256} assets:${local.assets_hash}"
  }
  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = filesha256(var.worker_bundle) == var.worker_bundle_sha256
      error_message = "Worker bundle differs from the reviewed SHA-256."
    }
  }
}

# No route/domain is created. Keep workers.dev and version previews disabled;
# custom-domain activation and secret provisioning require separate approval.
resource "cloudflare_workers_script_subdomain" "product" {
  account_id       = var.account_id
  script_name      = cloudflare_workers_script.product.script_name
  enabled          = false
  previews_enabled = false
}

# Applying/enabling a schedule requires separate environment approval.
resource "cloudflare_workers_cron_trigger" "database_backup" {
  count       = var.database_backup == null ? 0 : 1
  account_id  = var.account_id
  script_name = cloudflare_workers_script.product.script_name
  schedules   = [{ cron = var.database_backup.cron }]
}
