"use client";

import { useEffect, useState } from "react";
import { Globe2, LogOut, ShieldCheck, UserRound } from "lucide-react";
import api from "@/lib/axios";

export default function AccountPage() {
  const [user, setUser] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [code, setCode] = useState("");
  const [verificationChallengeId, setVerificationChallengeId] = useState("");
  const [verificationSent, setVerificationSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [domainSettings, setDomainSettings] = useState(null);
  const [domainInput, setDomainInput] = useState("");
  useEffect(() => {
    api
      .get("/auth/me")
      .then(({ data }) => setUser(data.user))
      .catch(() => setError("Could not load your account."));
    api
      .get("/account/domain")
      .then(({ data }) => {
        setDomainSettings(data);
        setDomainInput(data.domain || "");
      })
      .catch(() => {});
  }, []);
  const updateDomain = async (action) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const { data } = await api.post("/account/domain", {
        action,
        ...(action === "connect" ? { domain: domainInput } : {}),
      });
      const latest = await api.get("/account/domain");
      setDomainSettings(latest.data);
      setDomainInput(latest.data.domain || "");
      setMessage(data.message);
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not update your custom domain. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const logout = async () => {
    try {
      await api.post("/auth/logout");

      window.location.href = "/login";
      window.location.reload();
    } catch (error) {
      console.error("Logout failed:", error);
      setError("Could not sign out. Please try again.");
    }
  };
  const sendVerification = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const { data } = await api.post("/auth/email-verification", {
        action: "send",
      });
      setVerificationSent(true);
      setVerificationChallengeId(data.challengeId);
      setMessage(data.message || "A verification code was sent to your email.");
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not send a verification code. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const verifyEmail = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const { data } = await api.post("/auth/email-verification", {
        action: "verify",
        challengeId: verificationChallengeId,
        code,
      });
      setUser((current) => ({ ...current, isVerified: data.isVerified }));
      setVerificationSent(false);
      setVerificationChallengeId("");
      setCode("");
      setMessage(data.message);
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not verify your email. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const toggleTwoFactor = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const enabled = !user.twoFactorEnabled;
      const { data } = await api.post("/auth/two-factor", { enabled });
      setUser((current) => ({ ...current, twoFactorEnabled: data.twoFactorEnabled }));
      setMessage(data.message);
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not update two-factor authentication.",
      );
    } finally {
      setBusy(false);
    }
  };
  const changePassword = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const { data } = await api.post("/auth/change-password", {
        currentPassword,
        newPassword,
        confirmPassword: confirmNewPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      setUser((current) => ({ ...current, hasPassword: true }));
      setMessage(data.message);
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not update your password. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className='mx-auto max-w-6xl'>
      <p className='text-sm font-medium text-emerald-600'>Dashboard</p>
      <h1 className='mt-1 text-3xl font-bold text-slate-900'>My account</h1>
      <section className='mt-7 rounded-2xl border bg-white p-6 shadow-sm'>
        {!user && error ? (
          <p className='text-red-600'>{error}</p>
        ) : !user ? (
          <p className='text-slate-500'>Loading account…</p>
        ) : (
          <>
            <div className='flex items-center gap-4'>
              <div className='rounded-full bg-emerald-100 p-4 text-emerald-700'>
                <UserRound size={28} />
              </div>
              <div>
                <h2 className='font-semibold text-slate-900'>{user.name}</h2>
                <p className='text-sm text-slate-500'>{user.email}</p>
              </div>
            </div>
            {error && (
              <p role='alert' className='mt-5 rounded-lg bg-red-50 p-3 text-sm text-red-700'>
                {error}
              </p>
            )}
            {message && (
              <p role='status' className='mt-5 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700'>
                {message}
              </p>
            )}
            <div className='mt-6 space-y-6 border-t pt-6'>
              <section className='rounded-xl border border-slate-200 p-4 sm:p-5'>
                <div className='flex items-start gap-3'>
                  <Globe2 className='mt-0.5 text-emerald-600' size={20} />
                  <div className='min-w-0 flex-1'>
                    <h3 className='font-semibold text-slate-900'>Custom QR domain</h3>
                    <p className='mt-1 text-sm leading-6 text-slate-600'>
                      Connect a domain you own so QR links use your brand, for example scan.yourstore.com/r/abc123.
                      You must first add the domain to the hosting project that runs SmartQR.
                    </p>
                  </div>
                </div>
                {!domainSettings ? (
                  <p className='mt-4 text-sm text-slate-500'>Loading domain settings…</p>
                ) : !domainSettings.domain ? (
                  <form
                    className='mt-4 flex flex-col gap-3 sm:flex-row'
                    onSubmit={(event) => {
                      event.preventDefault();
                      updateDomain("connect");
                    }}
                  >
                    <input
                      aria-label='Custom domain'
                      type='text'
                      autoComplete='url'
                      placeholder='scan.yourstore.com'
                      value={domainInput}
                      onChange={(event) => setDomainInput(event.target.value)}
                      className='h-11 min-w-0 flex-1 rounded-lg border border-slate-300 px-3 text-sm'
                    />
                    <button
                      type='submit'
                      disabled={busy || !domainInput.trim()}
                      className='rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60'
                    >
                      {busy ? "Saving…" : "Connect domain"}
                    </button>
                  </form>
                ) : (
                  <div className='mt-4 space-y-4'>
                    <p className='text-sm font-medium text-slate-900'>
                      {domainSettings.domain}{" "}
                      <span className={domainSettings.verified ? "text-emerald-700" : "text-amber-700"}>
                        {domainSettings.verified ? "· Verified" : "· Awaiting verification"}
                      </span>
                    </p>
                    {!domainSettings.verified && (
                      <div className='space-y-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-700'>
                        <p>Add these DNS records with your domain provider:</p>
                        {domainSettings.target && (
                          <div>
                            <p className='font-medium'>CNAME (routes scans to SmartQR)</p>
                            <p className='break-all text-slate-600'>Name: {domainSettings.domain} · Target: {domainSettings.target}</p>
                          </div>
                        )}
                        {!domainSettings.target && (
                          <p className='rounded-md border border-amber-200 bg-amber-50 p-2 text-amber-800'>
                            SmartQR has not configured a DNS routing target yet. Contact support before adding this domain.
                          </p>
                        )}
                        <div>
                          <p className='font-medium'>TXT (proves you own the domain)</p>
                          {domainSettings.verificationHost && (
                            <p className='break-all text-slate-600'>Host/Name: {domainSettings.verificationHost.host} (DNS zone: {domainSettings.verificationHost.zone})</p>
                          )}
                          <p className='break-all text-slate-600'>Full record name: {domainSettings.verificationName}</p>
                          <p className='break-all text-slate-600'>Value: {domainSettings.verificationToken}</p>
                        </div>
                        <p className='text-xs leading-5 text-slate-500'>Use a subdomain such as scan.yourstore.com. If your DNS dashboard already shows the DNS zone, enter only the Host/Name value above; it will append the zone automatically. Your hosting provider must accept the domain and issue its HTTPS certificate before scans can load.</p>
                      </div>
                    )}
                    <div className='flex flex-wrap gap-2'>
                      {!domainSettings.verified && domainSettings.target && (
                        <button
                          type='button'
                          disabled={busy}
                          onClick={() => updateDomain("verify")}
                          className='rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60'
                        >
                          {busy ? "Checking…" : "Verify domain"}
                        </button>
                      )}
                      <button
                        type='button'
                        disabled={busy}
                        onClick={() => updateDomain("disconnect")}
                        className='rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 disabled:opacity-60'
                      >
                        Disconnect
                      </button>
                    </div>
                  </div>
                )}
              </section>
              <form onSubmit={changePassword}>
                <p className='text-sm font-semibold text-slate-900'>
                  {user.hasPassword ? "Change password" : "Set a password"}
                </p>
                {!user.hasPassword && (
                  <p className='mt-1 text-sm text-slate-600'>
                    Your account uses Google sign-in. You can set a password to also sign in with your email.
                  </p>
                )}
                <div className='mt-3 grid gap-3 sm:grid-cols-2'>
                  {user.hasPassword && (
                    <label className='text-sm text-slate-600 sm:col-span-2'>
                      Current password
                      <input
                        type='password'
                        autoComplete='current-password'
                        required
                        maxLength={128}
                        value={currentPassword}
                        onChange={(event) => setCurrentPassword(event.target.value)}
                        className='mt-1 h-11 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-900'
                      />
                    </label>
                  )}
                  <label className='text-sm text-slate-600'>
                    New password
                    <input
                      type='password'
                      autoComplete='new-password'
                      required
                      minLength={8}
                      maxLength={128}
                      pattern='(?=.*[A-Z])(?=.*[^A-Za-z0-9]).{8,128}'
                      title='Use at least 8 characters, including a capital letter and a special character.'
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                      className='mt-1 h-11 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-900'
                    />
                  </label>
                  <label className='text-sm text-slate-600'>
                    Confirm new password
                    <input
                      type='password'
                      autoComplete='new-password'
                      required
                      minLength={8}
                      maxLength={128}
                      value={confirmNewPassword}
                      onChange={(event) => setConfirmNewPassword(event.target.value)}
                      className='mt-1 h-11 w-full rounded-lg border border-slate-300 px-3 text-sm text-slate-900'
                    />
                  </label>
                </div>
                <p className='mt-2 text-xs text-slate-500'>
                  Use 8–128 characters, including a capital letter and a special character.
                </p>
                <button
                  type='submit'
                  disabled={busy || !newPassword || !confirmNewPassword}
                  className='mt-3 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60'
                >
                  {busy ? "Updating password…" : "Update password"}
                </button>
              </form>
              <div>
                <p className='text-sm font-semibold text-slate-900'>Email verification</p>
                <p className='mt-1 text-sm text-slate-600'>
                  {user.isVerified
                    ? "Your email address is verified."
                    : "Verify that you can receive email at this address."}
                </p>
                {!user.isVerified && !verificationSent && (
                  <button
                    type='button'
                    disabled={busy}
                    onClick={sendVerification}
                    className='mt-3 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60'
                  >
                    {busy ? "Sending code…" : "Send verification code"}
                  </button>
                )}
                {!user.isVerified && verificationSent && (
                  <form onSubmit={verifyEmail} className='mt-3 flex flex-wrap gap-2'>
                    <input
                      aria-label='Email verification code'
                      inputMode='numeric'
                      autoComplete='one-time-code'
                      pattern='[0-9]{6}'
                      maxLength={6}
                      required
                      value={code}
                      onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                      placeholder='Six-digit code'
                      className='h-11 w-40 rounded-lg border border-slate-300 px-3 text-sm'
                    />
                    <button
                      type='submit'
                      disabled={busy || code.length !== 6}
                      className='rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60'
                    >
                      {busy ? "Verifying…" : "Verify email"}
                    </button>
                    <button
                      type='button'
                      disabled={busy}
                      onClick={sendVerification}
                      className='rounded-lg border px-4 py-2.5 text-sm font-medium text-slate-700 disabled:opacity-60'
                    >
                      Resend code
                    </button>
                  </form>
                )}
              </div>
              <div className='border-t pt-6'>
                <div className='flex items-start gap-3'>
                  <ShieldCheck className='mt-0.5 text-emerald-600' size={20} />
                  <div>
                    <p className='font-semibold text-slate-900'>Two-factor authentication</p>
                    <p className='mt-1 text-sm leading-6 text-slate-600'>
                      {user.twoFactorEnabled
                        ? "Enabled. Sign-ins require a one-time code sent to your verified email."
                        : "Add a one-time email code after your password or Google sign-in."}
                    </p>
                  </div>
                </div>
                <button
                  type='button'
                  disabled={busy || (!user.isVerified && !user.twoFactorEnabled)}
                  onClick={toggleTwoFactor}
                  className='mt-3 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50'
                >
                  {user.twoFactorEnabled ? "Turn off two-factor authentication" : "Enable two-factor authentication"}
                </button>
                {!user.isVerified && !user.twoFactorEnabled && (
                  <p className='mt-2 text-xs text-slate-500'>Verify your email first to enable this setting.</p>
                )}
              </div>
            </div>
            <button
              onClick={logout}
              className='mt-7 inline-flex items-center gap-2 rounded-lg border border-red-200 px-4 py-2.5 text-sm font-medium text-red-600 hover:bg-red-50'
            >
              <LogOut size={16} /> Sign out
            </button>
          </>
        )}
      </section>
    </div>
  );
}
