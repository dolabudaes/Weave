"""Provision authorized moderator and App Review accounts from the server console."""

from argparse import ArgumentParser
from getpass import getpass

from . import main


def provision(email: str, username: str, *, reviewer: bool) -> dict:
    password = getpass(f"Password for {email}: ")
    if len(password) < 16:
        raise SystemExit("Use a password of at least 16 characters.")
    session = main.register(main.RegisterIn(email=email, username=username, password=password))
    user_id = session["user"]["id"]
    user = main.one("SELECT * FROM users WHERE id=?", (user_id,))
    main.execute(
        "UPDATE users SET role=?, is_test_account=?, email_verified_at=? WHERE id=?",
        ("user" if reviewer else "admin", int(reviewer), main.now_iso(), user_id),
    )
    user = main.one("SELECT * FROM users WHERE id=?", (user_id,))
    main.complete_onboarding(main.OnboardingIn(age_confirmed=True, terms_accepted=True, discoverable=reviewer), user)
    return user


def run() -> None:
    parser = ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    moderator = subcommands.add_parser("moderator")
    moderator.add_argument("email")
    moderator.add_argument("username")
    reviewers = subcommands.add_parser("review-pair")
    reviewers.add_argument("email_a")
    reviewers.add_argument("email_b")
    args = parser.parse_args()

    if not main.PRODUCTION:
        parser.error("Set APP_ENV=production before provisioning.")
    main.startup()
    if args.command == "moderator":
        provision(args.email, args.username, reviewer=False)
        print(f"Moderator account created for {args.email}.")
        return

    # This pair is searchable only by other review accounts on the same instance.
    alex = provision(args.email_a, "review_alex", reviewer=True)
    sam = provision(args.email_b, "review_sam", reviewer=True)
    for user in (alex, sam):
        main.update_visibility(main.VisibilityIn(show_city=False, show_intent=True), user)
        main.create_post(main.PostIn(text="I’m looking for a weekend photography walk.", visibility="public_tags"), user)
        main.create_intent(main.IntentIn(raw_text="Photography, street photos and a weekend photo walk"), user)
    for user in (alex, sam):
        main.generate_recommendations(user)
    print("App Review accounts created with sample posts and matching interests.")


if __name__ == "__main__":
    run()
