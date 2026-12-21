# Supabase email-code login setup

The app verifies email one-time codes inside the installed PWA. Configure the
Supabase email template to send the code instead of a browser magic link:

1. Open **Authentication → Email Templates → Magic Link** in the Supabase
   dashboard.
2. Replace the magic-link URL in the message body with `{{ .Token }}`, for
   example: `ログイン確認コード: {{ .Token }}`.
3. Save the template. Users can then enter the emailed code in the PWA.

The app uses Supabase `signInWithOtp` to send the code and `verifyOtp` to
validate it in the PWA's own browser context.
