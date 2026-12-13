type Props = {
  name: string;
  photoURL?: string | null;
  size?: number;
  className?: string;
};

/** First readable letter of a word; skips Thai leading vowels (เ แ โ ใ ไ). */
function firstLetter(word: string): string {
  return Array.from(word.replace(/^[เแโใไ]+/, ""))[0] ?? "";
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  // One Thai consonant reads better than two fragments of different words.
  if (/[\u0E00-\u0E7F]/.test(parts[0])) return firstLetter(parts[0]) || "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (firstLetter(parts[0]) + firstLetter(parts[1])).toUpperCase();
}

function colorFor(key: string): string {
  const palette = [
    "bg-rose-700",
    "bg-orange-700",
    "bg-amber-700",
    "bg-emerald-700",
    "bg-teal-700",
    "bg-sky-700",
    "bg-indigo-700",
    "bg-fuchsia-700",
  ];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length];
}

export function Avatar({ name, photoURL, size = 40, className = "" }: Props) {
  const style = { width: size, height: size };
  if (photoURL) {
    return (
      <img
        src={photoURL}
        alt={name}
        width={size}
        height={size}
        style={style}
        className={`shrink-0 rounded-full object-cover ${className}`}
        referrerPolicy="no-referrer"
      />
    );
  }
  return (
    <div
      style={style}
      className={`flex items-center shrink-0 justify-center rounded-full text-white font-semibold ${colorFor(
        name,
      )} ${className}`}
    >
      <span style={{ fontSize: size * 0.4 }}>{initialsOf(name)}</span>
    </div>
  );
}
