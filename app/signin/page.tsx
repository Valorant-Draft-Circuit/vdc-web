"use client";

import { signIn } from "next-auth/react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { DISCORD_LINK } from "@/lib/common/constants/urls";

// Auth.js sends sign-in and link failures here as ?error=<type>. Only these
// fixed messages are shown, never the parameter itself. A Riot account that's
// linked to someone else stays vague on purpose.
type ErrorMessage = { message: string; ticket: string };
const ERROR_MESSAGES = new Map<string, ErrorMessage>([
  [
    "OAuthAccountNotLinked",
    {
      message: "That Riot account couldn't be linked.",
      ticket: "If you think that's a mistake, open a ticket in our",
    },
  ],
]);
const DEFAULT_ERROR: ErrorMessage = {
  message: "Something went wrong signing in. Please try again.",
  ticket: "If it keeps happening, open a ticket in our",
};

function SignInNotice() {
  const error = useSearchParams().get("error");
  if (!error) return null;
  if (error === "riot-link-only") {
    return (
      <h2 className="mb-2 text-sm text-vdcWhite">
        Sign in with Discord first, then link your Riot account from your
        account page.
      </h2>
    );
  }
  const { message, ticket } = ERROR_MESSAGES.get(error) ?? DEFAULT_ERROR;
  return (
    <p role="alert" className="mb-2 text-sm text-vdcWhite">
      {message} {ticket}{" "}
      <a href={DISCORD_LINK} className="underline hover:text-vdcRed">
        Discord
      </a>
      .
    </p>
  );
}

export default function SignInPage() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-vdcWhite dark:bg-vdcBlack">
      <div className="bg-vdcGrey dark:bg-[#424549] shadow-lg rounded-xl py-15 px-15 text-center max-w-sm w-full">
        <div className="flex justify-center mb-6">
          <Image alt="vdc fl" src="/vdc-flame.svg" width={90} height={40} />
        </div>
        <Suspense fallback={null}>
          <SignInNotice />
        </Suspense>
        <button
          type="button"
          onClick={() => signIn("discord", { callbackUrl: "/" })}
          className="bg-[#5865F2] hover:brightness-90 text-white font-semibold py-2 px-4 rounded-lg w-full hover:cursor-pointer mt-4"
        >
          <h1>Sign in With Discord</h1>
        </button>
      </div>
    </div>
  );
}
