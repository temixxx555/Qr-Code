export default function TextPreview({ content }) {
  return (
    <article className="min-h-full bg-slate-50 px-5 py-10 text-slate-900">
      <div className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <h1 className="break-words text-2xl font-bold tracking-tight sm:text-3xl">
          {content.title || "Your title"}
        </h1>
        <p className="mt-5 whitespace-pre-wrap break-words text-base leading-7 text-slate-600">
          {content.text || "Your text will appear here."}
        </p>
      </div>
    </article>
  );
}
