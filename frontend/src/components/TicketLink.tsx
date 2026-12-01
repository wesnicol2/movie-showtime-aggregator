import type { ReactNode } from "react";
import { ticketDestination } from "../ticket-links";
import type { Screening } from "../types";

interface Props {
  screening: Screening;
  children?: ReactNode;
}

/** Keep the app open when visiting any ticket provider. */
export function TicketLink({ screening, children = "Tickets" }: Props) {
  const destination = ticketDestination(screening);
  if (!destination) return null;

  return (
    <a
      href={destination.url}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  );
}
