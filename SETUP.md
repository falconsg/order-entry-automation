# Setup

Plan an afternoon.
Creating draft orders stays off until the last step.

You need:

- a Shopify store, and an account that may create apps for it
- a mailbox that receives the orders, connected with [gmail-webhook](https://github.com/falconsg/gmail-webhook)
- a Cloudflare account with a domain on it
- a Google Cloud project, for staff sign-in
- a Claude API key
- Node 22.19 or newer

Shopify's pages below were read in December 2026, and its menus change.

## 1. Check that your store fits

- **Plan.** The server reads customer names, email addresses and addresses. Shopify says [custom apps need the Grow plan or higher](https://help.shopify.com/en/manual/apps/app-types/custom-apps) for that. We couldn't confirm whether the rule also covers apps made as in step 2, so ask Shopify first if you are on Basic.
- **SKUs.** Every product your customers order by number needs its SKU in Shopify, written exactly as on their orders.
- **Customers.** Each customer needs the email address they order from in Shopify. For B2B, that person has to be a contact of the company.

If you can, do steps 2 to 8 with a [development store](https://shopify.dev/docs/apps/build/dev-dashboard/development-stores) first.

## 2. Create the Shopify app

Custom apps are made in Shopify's [Dev Dashboard](https://shopify.dev/docs/apps/build/dev-dashboard/create-apps-using-dev-dashboard).
The store has to belong to the same organization as the app, or the server can't get a token.

1. Open the Dev Dashboard from your store's admin, choose **Apps**, **Create app**, **Start from Dev Dashboard**, and give it a name.
2. On the **Versions** page, keep the suggested App URL and enter these scopes:

   ```text
   read_products,read_inventory,read_customers,read_orders,read_all_orders,read_draft_orders,write_draft_orders
   ```

3. Choose **Release**.
4. Under **Settings**, **Access requests**, **Protected customer data access**, choose **Manage**. Request the customer data itself and the fields name, email and address. The reason is order management. For a custom app, access is given right away.
5. On the app's home page, choose **Install app** and pick your store.
6. Under **Settings**, find the **Client ID** and the **secret** for step 6.

| Scope | Why the server needs it |
| --- | --- |
| `read_products` | Find products by SKU, with their prices |
| `read_inventory` | Know whether Shopify counts a product's stock |
| `read_customers` | Find the customer, and the company for B2B |
| `read_orders`, `read_all_orders` | Notice a PO number that was used before. Without the second one, Shopify shows only the last 60 days |
| `read_draft_orders` | Notice repeats, and find a draft whose creation was unclear |
| `write_draft_orders` | Create the draft order |

Shopify has no scope that allows creating draft orders but not changing them.
The server only ever creates them.

## 3. Claude

Create an API key in the [Claude Console](https://platform.claude.com), in a workspace of its own with a spending limit.
The emails and files with orders are sent to Claude with it, and nothing else here uses it.
When the limit is reached, new orders wait on the page to be typed in by hand, so leave some room.

The default model is `claude-opus-5-5`.
To pay less, set `CLAUDE_MODEL` to `claude-sonnet-5-5` or `claude-haiku-5-5`; compare them on a few of your own orders first.
Any model you choose must support [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) and PDF files.

## 4. Put the server online

```bash
git clone https://github.com/falconsg/order-entry-automation.git
cd order-entry-automation
npm ci
npx wrangler login
```

In `wrangler.jsonc`, uncomment the `routes` line and replace `orders.example.com` with an address on your own domain.
Below, `https://YOUR-SERVER` stands for that address.

```bash
npx wrangler deploy
```

Opening `https://YOUR-SERVER/orders` now shows "Setup is not finished" and the settings that are missing.

## 5. Google sign-in for staff

In [Google Cloud](https://console.cloud.google.com), set up the OAuth consent screen.
With Google Workspace, choose the audience **Internal**.
Otherwise choose **External** and publish the app, or add each person who approves orders as a test user.
Then create an OAuth client of type **Web application**.
Add this redirect address: `https://YOUR-SERVER/login/callback`.

The server asks Google only for `openid` and `email`, to learn who is signing in.
It gets no access to anyone's mail, files or calendar.

## 6. Settings

In `wrangler.jsonc`:

| Setting | Value |
| --- | --- |
| `BUSINESS_NAME` | Shown at the top of the page |
| `TIME_ZONE` | Such as `America/Chicago`, from [this list](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones) |
| `APPROVER_EMAILS` | Google accounts that may open the page and approve, separated by commas |
| `CREATE_ENABLED` | Leave at `false` until step 8 |
| `SHOPIFY_STORE` | Your store's permanent address, such as `your-store.myshopify.com` |
| `SHOPIFY_CLIENT_ID` | From step 2 |
| `SHOPIFY_B2B` | `true` if you use companies in Shopify B2B, so their own prices and rules count |
| `LARGE_QUANTITY` | Point out any quantity above this |
| `CLAUDE_MODEL` | See step 3 |

Set the secrets one at a time; each command asks for the value:

```bash
npx wrangler secret put SHOPIFY_CLIENT_SECRET
```

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
```

```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

```bash
npx wrangler secret put INTAKE_SIGNING_SECRET
```

```bash
npx wrangler secret put COOKIE_KEY
```

Make the value for `INTAKE_SIGNING_SECRET` with this, and keep it for step 7:

```bash
node -e "console.log('whsec_' + require('crypto').randomBytes(32).toString('base64'))"
```

Make the value for `COOKIE_KEY` with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Then run `npx wrangler deploy` again.
The orders page now offers the Google sign-in.

## 7. Connect the mailbox

Set up [gmail-webhook](https://github.com/falconsg/gmail-webhook) with its own `SETUP.md`, and give it a route for orders in its `wrangler.jsonc`:

```json
{ "name": "orders", "label": "Orders", "url": "https://YOUR-SERVER/email", "secret": "ORDERS_SIGNING_SECRET" }
```

In the gmail-webhook folder, run `npx wrangler secret put ORDERS_SIGNING_SECRET` and give it the same value as `INTAKE_SIGNING_SECRET` in step 6.

Send only mail with orders to this label.
Every email that arrives here is read by Claude, which costs a little each time.

## 8. Test, then switch on

With `CREATE_ENABLED` still `false`, send real orders from the past to the mailbox:

- [ ] A PDF order. It shows up within a few minutes, with the PDF next to the form. Compare every line.
- [ ] A CSV order, and one that is only in the email's text.
- [ ] A scanned PDF, if you get those. Look closely at the numbers.
- [ ] An order with a PO number that is already in Shopify. It is pointed out.
- [ ] An order from an address that isn't a customer. No customer is picked.
- [ ] A normal email without an order. It ends up under "Emails that are not orders".
- [ ] For B2B: the prices are the company's own.
- [ ] Look at "Verified sender" for a few real customers. This has not been tested with real Gmail, so see whether it fits what you know.
- [ ] Sign in with a Google account that isn't on the list. It is refused.

Reject the old orders you used for testing, so nobody approves them by mistake.
Then set `CREATE_ENABLED` to `true`, run `npx wrangler deploy`, and:

- [ ] Approve one order. Exactly one draft order appears in Shopify, with the right customer, lines, prices, address and PO number.
- [ ] Choose the price on the order for one line and approve. The draft has that price.
- [ ] Delete the test drafts in Shopify.

If a setting is missing or wrong, the orders page names it.
Until it is fixed, gmail-webhook holds new orders back and sends them later.

If something else doesn't work, look at `npx wrangler tail`.
To stop creating draft orders, set `CREATE_ENABLED` to `false` and deploy.

## What it costs to run

| | Price |
| --- | --- |
| Claude, per email | A few cents for a short order with the default model, by our estimate. Long PDFs cost more |
| [Cloudflare](https://developers.cloudflare.com/workers/platform/pricing/) | $5 a month for the paid plan. The free plan allows only 10 ms of computing per request, which we expect to be too little for reading files |
| Shopify | Nothing beyond your plan |

By the end of September 2027, move to a newer Shopify API version: change `API_VERSION` in `src/shopify/queries.ts`, run `npm run check`, and repeat the tests above.
