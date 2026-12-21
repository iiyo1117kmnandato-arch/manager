# Supabase password login setup

The app uses email and password directly in the PWA. It does not send an email
to log in or create an account, so Custom SMTP is not required.

1. In Supabase, open **Authentication → Sign In / Providers → Email**.
2. Keep the Email provider enabled and turn **Confirm email** off.
3. Leave **Custom SMTP** off.

With email confirmation enabled, Supabase does not return a login session after
sign-up and requires an email confirmation. The app will report this in the
login panel.

Email is only used as the account identifier; it is not pre-registered as an
SMTP sender. Since email ownership is not verified, users can claim an address
they do not own. This setup is best for personal use.

Existing OTP users who are still signed in should set a password in the app
before signing out. OTP accounts do not automatically have a password. If
signed out, regaining access to an OTP-only account requires email delivery to
be configured temporarily or a separate account/data migration. Password
recovery by email is not available without SMTP, so keep the password safe.
