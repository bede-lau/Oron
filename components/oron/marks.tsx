import { Avatar, AvatarFallback } from "@/components/ui/avatar";

export function OronMark({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 40 40" fill="none" aria-hidden="true" focusable="false"><circle cx="20" cy="20" r="13.25" stroke="currentColor" strokeWidth="2.2" /><path d="M12.4 21.3h15.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>;
}

export function OronAvatar() {
  return <Avatar className="oron-avatar" aria-hidden="true"><AvatarFallback><OronMark /></AvatarFallback></Avatar>;
}

export function GoogleMark() {
  return <span className="google-mark" aria-hidden="true"><img src="/brands/google-g.png" alt="" width={20} height={20} /></span>;
}
