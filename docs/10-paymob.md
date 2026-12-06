# Paymob setup and webhook testing

Cartura uses Paymob for card checkout and Paymob callbacks for payment status updates. The backend creates a Paymob Intention, redirects the customer to Unified Checkout, then processes the Transaction Processed callback to update the payment and order.

This guide matches the current implementation:

- Checkout creates an intention through `POST /v1/intention/` and uses the configured card integration ID.
- The customer is sent to Paymob Unified Checkout (`/unifiedcheckout/?publicKey=...&clientSecret=...`).
- Cartura verifies the callback HMAC before applying payment changes.
- The webhook endpoint is `POST /api/v1/payments/paymob/webhook` (public HTTPS URL required in production).

## Required Paymob values

Configure these backend environment variables:

```dotenv
PAYMOB_BASE_URL=https://accept.paymob.com
PAYMOB_API_KEY=            # API key (used for refund auth token)
PAYMOB_SECRET_KEY=         # Secret key (used to create intentions)
PAYMOB_PUBLIC_KEY=         # Public key (used to build Unified Checkout URL)
PAYMOB_HMAC_SECRET=        # HMAC secret (used to verify transaction callbacks)
PAYMOB_CARD_INTEGRATION_ID=123456  # Card integration ID from the Paymob dashboard
PAYMOB_WEBHOOK_URL=https://api.example.com/api/v1/payments/paymob/webhook
PAYMOB_REDIRECTION_URL=https://shop.example.com/checkout/return
PAYMOB_INTENTION_EXPIRATION_SECONDS=3600
PAYMOB_REFUND_ENDPOINT=    # Required only for refund API calls
```

Notes:

- `PAYMOB_WEBHOOK_URL` must be a public HTTPS URL. Cartura rejects localhost/local callback URLs during checkout configuration checks.
- `PAYMOB_REDIRECTION_URL` should point to the frontend return route. Cartura's frontend return route is `/checkout/return`, which forwards the user to `/checkout/result`.
- `PAYMOB_CARD_INTEGRATION_ID` must be the numeric integration ID for the currency configured by the app (`EGP` in the current contracts).
- Keep all Paymob secrets server-side. Never expose them as `NEXT_PUBLIC_*` variables.

## Dashboard setup

The Paymob dashboard UI can change, but the setup flow is generally:

1. Sign in to the Paymob dashboard.
2. Open **Settings**.
3. Open **Payment Integrations**.
4. Click **Create Integration** / **Add** (label may vary).
5. Select the channel as **Non-Shopify** (custom website/API integration).
6. Select the integration type that matches this codebase's checkout flow:
   - Cartura currently uses a **card** payment integration with Paymob's Intention API + Unified Checkout.
   - Choose the **Card / Online Card** integration type (or the equivalent card integration option shown in your dashboard) for the account/currency you are configuring.
   - If your Paymob account shows different names, pick the card integration whose Integration ID is meant to be passed as a payment method to the Intention API.
7. Complete the integration details required by Paymob and save it.
8. Open the created integration and copy its **Integration ID** into `PAYMOB_CARD_INTEGRATION_ID`.
9. In the same integration settings, configure callbacks/URLs:
   - **Transaction processed callback / webhook URL**: set to your Cartura webhook URL, for example `https://api.example.com/api/v1/payments/paymob/webhook`.
   - **Redirection URL**: set to your frontend return URL, for example `https://shop.example.com/checkout/return`.
10. Save the integration.

Also collect the account keys used by Cartura:

- **API Key**: used by Cartura when requesting a legacy auth token for refunds.
- **Secret Key**: used as `Authorization: Token <secret>` when creating intentions.
- **Public Key**: used in the Unified Checkout URL.
- **HMAC Secret**: used to verify webhook signatures.

These are typically available in Paymob dashboard settings/account keys sections. Use the values from the same Paymob environment (test/live) as the integration.

## How Cartura uses the configured integration

For a card checkout, Cartura:

1. Validates that Paymob secret/public/HMAC keys, webhook URL, and card integration ID are configured.
2. Creates an order/payment record in a pending checkout state.
3. Calls Paymob Intention API with:
   - amount in minor units (cents),
   - currency (`EGP`),
   - `payment_methods: [PAYMOB_CARD_INTEGRATION_ID]`,
   - `notification_url: PAYMOB_WEBHOOK_URL`,
   - `redirection_url: PAYMOB_REDIRECTION_URL`.
4. Redirects the customer to Unified Checkout.
5. Receives the Paymob transaction callback, verifies HMAC, stores the webhook event, and applies the allowed payment/order transition.

Relevant code:

- `backend/src/config/paymob.ts` - config and checkout configuration checks.
- `backend/src/infrastructure/payments/paymob.client.ts` - Intention, Unified Checkout URL, refund, HMAC verification.
- `backend/src/infrastructure/payments/paymob.utils.ts` - callback HMAC calculation.
- `backend/src/modules/payments/*` - webhook route/controller/service/repository.
- `frontend/src/app/(landing)/checkout/return/route.ts` - redirects Paymob return to checkout result page.

## Testing the webhook

### 1. Run the backend with a public HTTPS URL

Paymob cannot call `localhost`. For local development, expose the backend with a tunnel that provides a public HTTPS URL.

Example flow:

1. Start Redis, backend, and frontend normally.
2. Start a tunnel to your local backend port (default `4000`), for example with ngrok or Cloudflare Tunnel.
3. Set `PAYMOB_WEBHOOK_URL` to the tunnel URL plus the Cartura webhook path:

   ```dotenv
   PAYMOB_WEBHOOK_URL=https://<your-tunnel>/api/v1/payments/paymob/webhook
   ```

4. Restart the backend so the new env var is loaded.
5. Make sure the same webhook URL is configured in the Paymob dashboard integration.

The webhook route is mounted under the API prefix:

```text
POST /api/v1/payments/paymob/webhook?hmac=<paymob-hmac>
```

### 2. Use Paymob test mode

Use Paymob test/sandbox credentials and a test card integration from your Paymob account. Complete a normal checkout from Cartura:

1. Add a product to cart.
2. Start checkout and choose card payment.
3. Complete the Paymob test payment.
4. Confirm the browser returns to `/checkout/return` and then `/checkout/result`.

### 3. Confirm Cartura processed the callback

After payment, verify:

- The order/payment status updated as expected.
- A webhook event was recorded (management API/UI: payment webhook events).
- Duplicate callbacks do not double-apply changes.
- Mismatched amount/currency/integration callbacks are marked for manual review.

Useful checks:

```bash
# backend tests covering webhook/payment logic
cd backend
corepack pnpm exec tsx --test "src/modules/payments/*.test.ts"
```

You can also inspect webhook events through the authenticated management endpoints:

- `GET /api/v1/management/payments/webhook-events`
- `GET /api/v1/management/payments/webhook-events/:eventId`
- `POST /api/v1/management/payments/webhook-events/:eventId/reprocess` (requires payment webhook reprocess permission)

### 4. Manual callback simulation (advanced)

Manual simulation must include a valid Paymob HMAC calculated with `PAYMOB_HMAC_SECRET` using the same transaction fields/order as Paymob's Transaction Processed callback. If the HMAC is missing or invalid, Cartura rejects the request.

For normal development, prefer a real Paymob test transaction over hand-crafted webhook payloads.

## Troubleshooting

- **`PAYMOB_WEBHOOK_NOT_PUBLIC` / checkout fails before redirect**: `PAYMOB_WEBHOOK_URL` is missing, not HTTPS, or points to localhost. Use a public HTTPS tunnel/domain.
- **`PAYMOB_HMAC_INVALID` / `PAYMOB_HMAC_MISSING`**: dashboard HMAC secret does not match `PAYMOB_HMAC_SECRET`, or the callback was not sent by Paymob with the expected `hmac` query parameter.
- **`PAYMOB_INTEGRATION_NOT_CONFIGURED`**: `PAYMOB_CARD_INTEGRATION_ID` is missing/invalid for the configured currency.
- **Webhook received but marked unmatched/manual review**: check merchant order ID, amount, currency, integration ID, and payment record metadata. Cartura keeps uncertain events for review instead of guessing.
- **Redirect works but order stays pending**: confirm the webhook URL is reachable publicly, points to `/api/v1/payments/paymob/webhook`, and the backend has the correct Paymob keys.

## Production checklist

- Use HTTPS URLs for both webhook and redirection.
- Use final production domains (no tunnel URLs).
- Configure Paymob dashboard with the same production webhook/redirection URLs.
- Verify a real low-value or provider-approved test transaction before launch.
- Keep `PAYMOB_HMAC_SECRET` configured; Cartura requires it before checkout.
- Monitor failed webhook events and manual-review cases.
