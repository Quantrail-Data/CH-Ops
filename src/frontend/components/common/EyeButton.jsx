import { useState } from "react";
import Icon from "./Icon";

export default function EyeButton({isViewFlag, setIsViewFlag}) {
  const [btnFocused, setBtnFocused] = useState(false);


  const style = {
    position: "absolute",
    right: "10px",
    top: "17%",
  };

  return (
    <button
      type="button"
      onFocus={() => setBtnFocused(true)}
      onBlur={() => setBtnFocused(false)}
      className="password-eye"
      aria-label={isViewFlag ? "Hide" : "Show"}
      title={isViewFlag ? "Hide" : "Show"}
      aria-pressed={!!isViewFlag}
      onClick={() => setIsViewFlag(!isViewFlag)}
    >
      <Icon
        className={isViewFlag ? "ti ti-eye-off" : "ti ti-eye"}
        style={
          btnFocused
            ? {
                ...style,
                color: "var(--accent)",fontSize: "1.1500rem"
              }
            : { ...style, fontSize: "1.0625rem" }
        }
      />
    </button>
  );
}
