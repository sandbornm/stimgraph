terraform {
  required_version = ">= 1.10"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }
  backend "gcs" {
    prefix = "stimgraph/gemini-review"
  }
}

locals {
  project = "gen-lang-client-0760592115"
}

provider "google" {
  project = local.project
}

resource "google_iam_workload_identity_pool" "review" {
  workload_identity_pool_id = "stimgraph-review"
  display_name              = "Stimgraph PR review"
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.review.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  attribute_mapping = {
    "google.subject"          = "assertion.sub"
    "attribute.repository_id" = "assertion.repository_id"
  }
  attribute_condition = join(" && ", [
    "assertion.repository_owner_id == '35283365'",
    "assertion.repository_id == '1354814958'",
    "assertion.ref == 'refs/heads/main'",
    "assertion.event_name == 'workflow_dispatch'",
    "assertion.workflow_ref == 'sandbornm/stimgraph/.github/workflows/gemini-review.yml@refs/heads/main'",
  ])
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_project_iam_custom_role" "review" {
  project     = local.project
  role_id     = "stimgraphGeminiReview"
  title       = "Stimgraph Gemini review"
  permissions = ["aiplatform.endpoints.predict", "serviceusage.services.use"]
}

resource "google_project_iam_member" "review" {
  project = local.project
  role    = google_project_iam_custom_role.review.id
  member  = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.review.name}/attribute.repository_id/1354814958"
}
