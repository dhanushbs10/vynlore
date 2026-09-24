import { useState } from "react";
import { Star } from "lucide-react";

interface StarRatingProps {
  value: number;
  onChange?: (value: number) => void;
  size?: number;
  className?: string;
}

export default function StarRating({ value, onChange, size = 12, className = "" }: StarRatingProps) {
  const [hover, setHover] = useState(0);
  const preview = onChange ? (hover || value) : value;

  return (
    <div
      className={`inline-flex items-center gap-[3px] ${onChange ? "cursor-pointer" : ""} ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      {[1, 2, 3, 4, 5].map((n) => {
        const filled = n <= preview;
        return (
          <Star
            key={n}
            size={size}
            fill={filled ? "currentColor" : "none"}
            className={filled ? "text-accent" : "text-text-muted"}
            onMouseEnter={onChange ? () => setHover(n) : undefined}
            onMouseLeave={onChange ? () => setHover(0) : undefined}
            onClick={
              onChange
                ? (e) => {
                    e.stopPropagation();
                    onChange(n);
                  }
                : undefined
            }
          />
        );
      })}
    </div>
  );
}