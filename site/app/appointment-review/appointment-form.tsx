"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { appointmentReview } from "@/lib/oron/appointment-sandbox";

type Review = Awaited<ReturnType<typeof appointmentReview>>;
export function AppointmentForm({initial}:{initial:Review}) {
  const [review,setReview] = useState(initial);
  const [pending,setPending] = useState(false);
  const [error,setError] = useState("");
  const q=review.quote;
  async function change(operation:"approve"|"cancel"|"check") {
    setPending(true);
    setError("");
    try {
      const response=await fetch("/api/appointment-review/"+encodeURIComponent(review.id),{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,revision:review.revision}),
      });
      const data=await response.json();
      if (!response.ok || !data || typeof data!=="object" || !("quote" in data) || !("state" in data)) {
        const message=data && typeof data==="object" && "error" in data && typeof data.error==="string" ? data.error : "Refresh the review and check the appointment status.";
        throw new Error(message);
      }
      setReview(data as Review);
    } catch (e) {setError(e instanceof Error ? e.message : "The appointment status is unavailable.");}
    finally {setPending(false);}
  }
  const lines=[
    ["Provider",q.merchant],["Service",q.service+" (ID "+q.serviceId+")"],["Staff",q.staff+" (ID "+q.providerId+")"],["Attendee",q.customer+" (ID "+q.customerId+")"],
    ["Starts",q.start+" UTC"],["Ends",q.end+" UTC"],["Total","Free"],["Cancellation terms",q.terms],["Provider note","Oron appointment "+review.revision],
  ];
  return <section className="space-y-5">
    <h1 className="text-2xl font-semibold">Review test appointment</h1>
    <dl className="space-y-2">{lines.map(([label,value])=><div key={label}><dt className="text-sm text-muted-foreground">{label}</dt><dd className="break-words">{value}</dd></div>)}</dl>
    <p role="status">{review.state==="confirmed" ? "Booking confirmed by the provider. Reference "+review.providerId :
      review.state==="unknown" || review.state==="executing" ? "Awaiting provider confirmation. Check the existing booking before making another request." :
      review.state==="cancelled" ? "Draft cancelled." : review.state==="draft" ? "Review the details before booking." : "Booking failed."}</p>
    {error && <p role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {review.state==="draft" && <>
        <Button disabled={pending} onClick={()=>void change("approve")}>Approve and book test appointment</Button>
        <Button disabled={pending} variant="outline" onClick={()=>void change("cancel")}>Cancel draft</Button>
      </>}
      {(review.state==="unknown" || review.state==="executing") && <Button disabled={pending} variant="outline" onClick={()=>void change("check")}>Check provider status</Button>}
    </div>
  </section>;
}
