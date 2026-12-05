// Synthetic single-file fixture for mocked Terraform plans; never deploy.
export default {
  fetch() {
    return new Response("synthetic-plan-only", { status: 503 });
  },
};
