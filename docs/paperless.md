# Receipts with Paperless-ngx

Mise sends receipt photos to Paperless-ngx, which does the OCR. Mise then reads the text, matches lines to your products and asks you to check them.

## Install Paperless-ngx on Unraid

1. In **Apps**, install **Redis** and then **paperless-ngx**. Point paperless-ngx at Redis (`PAPERLESS_REDIS=redis://YOUR_UNRAID_IP:6379`) and at a database. It can share your PostgreSQL 16 container: create a second database called `paperless`.
2. Set `PAPERLESS_OCR_LANGUAGE=eng`.
3. Open Paperless, create your user, then go to **Profile → API Auth Token** and create a token.

## Connect Mise

In Mise go to **Settings → Integrations → Paperless-ngx**:

- Address: as the Mise container reaches it, for example `http://YOUR_UNRAID_IP:8000`.
- Token: the API token from Paperless.
- Press **Test**, then turn it on.
- Optional: "Delete from Paperless after import" keeps receipts out of your document archive.

## Using it

**Shopping → Receipts → Add receipt**, take a photo, and wait a minute while Paperless reads it. Mise shows each line with the product it thinks it is. Fix any that are wrong and save. Mise remembers your corrections for next time, records the prices and counts the total against the month's budget.

No Paperless? You can still paste receipt text, for example from an emailed e-receipt.
