import { redirect } from "next/navigation";

/** Las cuentas las crea administración en /admin/users: aquí no hay registro. */
export default function SignUpPage() {
  redirect("/sign-in");
}
