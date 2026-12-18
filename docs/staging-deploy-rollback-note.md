# Staging deploy note: rollback blocks secret sync

`wrangler secret bulk` edits the latest Worker version. If staging was
rolled back, the latest version is not the deployed one and Cloudflare
rejects the secret edit, so the Deploy Staging workflow fails before
`wrangler deploy` runs and no new code ever lands.

Recovery: deploy/promote the latest version first, then rerun the
workflow so secret sync passes and the new code uploads. Staging may
serve the rolled-back-away version briefly during recovery.
