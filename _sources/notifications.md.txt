# Notifications

Open **Settings → Notifications** (`/settings#notifications`) to choose events,
delivery methods and review past deliveries for your account.

## Subscriptions

Choose events and select **Save defaults**. For example, select **Task created**,
**Task moved** and **Session created** to follow new work and changes in task
placement. The in-app inbox and any other enabled destination following your
defaults pick up those changes. Clearing every event stops new alerts for
those destinations. Existing history remains available.

A new account starts with no events selected. When upgrading, your previous
inbox selection becomes your defaults. Existing Bark devices and email
recipients retain their individual selections as **Custom**.

## Delivery methods

Choose **Customize** beside a destination. Leave **Follow default subscriptions**
checked to track future changes. Clear it to choose events for just that
destination. Clear **Enable delivery** to pause it without losing your choices.

| Method | Setup |
| --- | --- |
| In-app | Open the bell for recent notifications or **Inbox** for older items and read receipts. |
| Bark | Select **Add device**, enter a name and the device key from Bark, then save. The list shows only the end of the key. Leave the replacement field blank to keep it. |
| Email | Select **Add recipient**, enter a name and one email address, then save. Verify and enable each address separately. |

For email, select **Send verification code** in the saved recipient's settings.
Enter the six digits sent to that mailbox and select **Verify email**. Check
**Enable delivery**, then **Save recipient**. Each code lasts ten minutes
and allows five attempts. Email tests and verification requests share a
one-minute limit per user. Changing the address requires a new verification.
Only request a code or send a test to a destination you control.

If the site has no sender, you can still save addresses. An administrator
must configure **Admin Settings → Outgoing email** (`/settings#smtp`) before
the server can send verification codes or mail. See
[Site SMTP sender](components/service-structure.md#site-smtp-sender) for host
requirements and sender rotation.

## Delivery history

Each event appears once. Expand it to see when each destination was attempted,
whether it succeeded and any retries. The summary counts the latest status of
each destination, so a successful retry counts as one success.

Open **Customize → Delivery history** for a read-only log of one inbox, device
or recipient. **Sent** means the item reached the in-app inbox or the provider
accepted it. It does not confirm that a person read it. Use **Refresh** to
check pending attempts and **Older** or **Newer** to move between pages.
See [delivery troubleshooting](components/service-structure.md#delivery-and-verification)
for other statuses.
