import { notFound } from "next/navigation";

/** Any address under /<locale>/ that no page matches: the translated 404 (../not-found.tsx). */
export default function Missing(): never {
  notFound();
}
