import { Sidebar } from "@/components/sidebar";
import { AcademicYearContext } from "@/components/academic-year-context";

export default function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <main className="min-w-0 flex-1 px-4 pb-4 pt-16 md:ml-64 md:p-8">
        <AcademicYearContext>{children}</AcademicYearContext>
      </main>
    </div>
  );
}
