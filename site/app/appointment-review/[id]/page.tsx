import { notFound } from "next/navigation";
import { requireChatGPTUser } from "@/app/chatgpt-auth";
import { appointmentReview } from "@/lib/oron/appointment-sandbox";
import { HttpError, ownerForUser } from "@/lib/oron/auth";
import { AppointmentForm } from "../appointment-form";

export const dynamic = "force-dynamic";
export const metadata = {title:"Appointment review · Oron",robots:{index:false,follow:false}};

export default async function AppointmentPage({params}:{params:Promise<{id:string}>}) {
  const {id} = await params;
  const user = await requireChatGPTUser("/appointment-review/"+encodeURIComponent(id));
  await ownerForUser(user);
  let review:Awaited<ReturnType<typeof appointmentReview>>;
  try {
    review = await appointmentReview(user.userId,id);
  } catch(error) {
    if (error instanceof HttpError && error.status===404) notFound();
    throw error;
  }
  return <main className="mx-auto w-full max-w-2xl px-4 py-10"><AppointmentForm initial={review} /></main>;
}
