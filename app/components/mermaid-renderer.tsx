"use client";

import { useModalState } from "./use-modal-state";
import { Modal, ImageDialog } from "./modal";
import { Button } from "@base-ui/react/button";

import { useEffect, useRef, useState } from "react";
import mermaid from "mermaid";
import clsx from "clsx";

export function MermaidRenderer({ code }: { code: string }) {
  const image = useModalState<{ src: Blob }>();

  const ref = useRef<HTMLDivElement>(null);
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    if (!ref.current) return;

    setHasError(false);
    void mermaid
      .run({
        nodes: [ref.current],
        suppressErrors: true,
      })
      .catch((error: unknown) => {
        setHasError(true);
        console.error("[Mermaid]", error instanceof Error ? error.message : error);
      });
  }, [code]);

  function viewSvgInNewWindow() {
    const svg = ref.current?.querySelector("svg");
    if (!svg) return;

    const text = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([text], { type: "image/svg+xml" });
    image.show({ src: blob });
  }

  if (hasError) return null;

  return (
    <>
      <Button
        nativeButton={false}
        render={<div ref={ref} />}
        className={clsx("no-dark", "mermaid")}
        style={{ cursor: "pointer", overflow: "auto" }}
        onClick={viewSvgInNewWindow}
      >
        {code}
      </Button>
      <Modal {...image.modalProps}>{image.data && <ImageDialog {...image.data} />}</Modal>
    </>
  );
}
