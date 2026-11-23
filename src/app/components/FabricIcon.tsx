export default function FabricIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      {...props}
    >
      <path d="M12 2L2 7v10c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V7l-10-5zm0 18c-3.87-.94-7-5.04-7-9V8.3l7-3.5 7 3.5V11c0 3.96-3.13 8.06-7 9z" />
      <path d="M7 11h2v5H7zm4-3h2v8h-2zm4 1h2v7h-2z" />
    </svg>
  );
}
