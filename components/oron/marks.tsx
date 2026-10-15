import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

export function OronMark({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 40 40" fill="none" aria-hidden="true" focusable="false"><circle cx="20" cy="20" r="13.25" stroke="currentColor" strokeWidth="2.2" /><path d="M12.4 21.3h15.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>;
}

export function OronAvatar() {
  return <Avatar className="oron-avatar" aria-hidden="true"><AvatarImage src="/images/oron-avatar-v1.webp" alt="" width={256} height={256} decoding="async" /><AvatarFallback><OronMark /></AvatarFallback></Avatar>;
}

export function GoogleMark() {
  return <span className="google-mark" aria-hidden="true"><svg width={20} height={20} viewBox="0 0 48 48" fill="none" focusable="false">
    <path fill="#4285F4" d="M43.61 24.46c0-1.36-.12-2.67-.35-3.93H24v7.43h11a9.4 9.4 0 0 1-4.08 6.17v5h6.6c3.86-3.55 6.09-8.78 6.09-14.67Z" />
    <path fill="#34A853" d="M24 44c5.51 0 10.13-1.83 13.51-4.95l-6.6-5c-1.83 1.22-4.16 1.95-6.91 1.95-5.31 0-9.8-3.59-11.4-8.41H5.81v5.16A20 20 0 0 0 24 44Z" />
    <path fill="#FBBC05" d="M12.6 27.59a12.02 12.02 0 0 1 0-7.18v-5.16H5.81a20 20 0 0 0 0 17.5l6.79-5.16Z" />
    <path fill="#EA4335" d="M24 12c3 0 5.69 1.03 7.82 3.05l5.86-5.86A19.6 19.6 0 0 0 24 4 20 20 0 0 0 5.81 15.25l6.79 5.16C14.2 15.59 18.69 12 24 12Z" />
  </svg></span>;
}
