"use client";

import Modal from "./Modal";

/** Same-page image preview (fullscreen-ish modal). */
export default function ImageLightbox({ open, src, alt, onClose }) {
  return (
    <Modal open={open && Boolean(src)} title={alt || "Preview"} onClose={onClose} wide>
      {src ? (
        <div className="dd-lightbox">
          <img src={src} alt={alt || "Preview"} />
          <a href={src} target="_blank" rel="noreferrer" className="ghost">
            Open original
          </a>
        </div>
      ) : null}
    </Modal>
  );
}
