import { Bot } from "lucide-react";
export const DuetAvatar = ({ size = 42 }: { size?: number }) => <div className="rounded-full bg-blue-700 text-white grid place-items-center shrink-0" style={{ width: size, height: size }}><Bot size={Math.round(size * 0.55)} /></div>;
