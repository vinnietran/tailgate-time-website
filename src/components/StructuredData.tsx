// A script element is raw text. Keep quotes intact for JSON parsers and escape
// every opening angle bracket so embedded data cannot end the script element.
export default function StructuredData({ data }: { data: Record<string, unknown> }) {
  const json = JSON.stringify({ "@context": "https://schema.org", ...data }).replace(/</g, "\\u003c");
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
