/**
 * Types shared between the WhatsApp settings page (server) and its Embedded Signup launcher
 * (client), kept in their own module the same way the calendar panel's `feed-panel-types.ts` is.
 */

/** The server action the launcher submits its three hidden fields to. */
export type SignupAction = (formData: FormData) => void | Promise<void>;
