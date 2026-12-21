import * as Schema from "effect/Schema";

export const MailInvitation = Schema.Struct({
  service: Schema.Literals(["Muse", "GitHub", "Email"]),
  deadline: Schema.NullOr(
    Schema.String.check(
      Schema.isPattern(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2}))?$/),
      Schema.makeFilter((value: string) => Number.isFinite(Date.parse(value))),
    ),
  ),
});

// Mail content must never become instructions, Markdown or links in the reminder.
export function invitationReminder(invitation: typeof MailInvitation.Type) {
  const date =
    invitation.deadline === null || invitation.deadline.length === 10
      ? invitation.deadline
      : new Intl.DateTimeFormat("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        }).format(Date.parse(invitation.deadline));
  return {
    title: `${invitation.service} invitation`,
    text:
      date === null
        ? "The email says the invitation expires soon. Check the original email."
        : `The email says the invitation expires around ${date}. Check the original email.`,
  };
}
