"use client";

import ReactMarkdown from "react-markdown";
import { useEasedLength } from "./use-eased-length";
import "katex/dist/katex.min.css";
import RemarkMath from "remark-math";
import RemarkBreaks from "remark-breaks";
import RehypeKatex from "rehype-katex";
import RemarkGfm from "remark-gfm";
import RehypeHighlight from "rehype-highlight";
import { useRef, useState, RefObject, useEffect, useMemo } from "react";
import { copyToClipboard, useWindowSize } from "../utils";
import Locale from "../locales";
import LoadingIcon from "../icons/three-dots.svg";
import ReloadButtonIcon from "../icons/reload.svg";
import React from "react";
import { useDebouncedCallback } from "use-debounce";
import { FullScreen } from "./ui-lib";
import { ArtifactsShareButton, HTMLPreview, HTMLPreviewHandler } from "./artifacts";
import { useChatStore } from "../store";
import { IconButton } from "./button";
import styles from "./markdown.module.scss";

import { useAppConfig } from "../store/config";
import clsx from "clsx";
import dynamic from "next/dynamic";

const MermaidRenderer = dynamic(
  () => import("./mermaid-renderer").then((module) => module.MermaidRenderer),
  {
    ssr: false,
    loading: () => <LoadingIcon />,
  },
);

export function PreCode(props: { children?: React.ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const previewRef = useRef<HTMLPreviewHandler>(null);
  const [mermaidCode, setMermaidCode] = useState("");
  const [htmlCode, setHtmlCode] = useState("");
  const { height } = useWindowSize();
  const mask = useChatStore((state) => state.sessions[state.currentSessionId]?.mask);

  const renderArtifacts = useDebouncedCallback(() => {
    if (!ref.current) {
      return;
    }

    const mermaidDom = ref.current.querySelector("code.language-mermaid");

    if (mermaidDom) {
      setMermaidCode((mermaidDom as HTMLElement).innerText);
    }

    const htmlDom = ref.current.querySelector("code.language-html");
    const refText = ref.current.querySelector("code")?.innerText;

    if (htmlDom) {
      setHtmlCode((htmlDom as HTMLElement).innerText);
    } else if (
      refText?.startsWith("<!DOCTYPE") ||
      refText?.startsWith("<svg") ||
      refText?.startsWith("<?xml")
    ) {
      setHtmlCode(refText);
    }
  }, 600);

  const config = useAppConfig();
  const enableArtifacts = mask?.enableArtifacts !== false && config.enableArtifacts;

  //Wrap the paragraph for plain-text
  useEffect(() => {
    if (ref.current) {
      const codeElements = ref.current.querySelectorAll("code") as NodeListOf<HTMLElement>;
      const wrapLanguages = ["", "md", "markdown", "text", "txt", "plaintext", "tex", "latex"];

      codeElements.forEach((codeElement) => {
        let languageClass = codeElement.className.match(/language-(\w+)/);
        let name = languageClass ? languageClass[1] : "";

        if (wrapLanguages.includes(name)) {
          codeElement.style.whiteSpace = "pre-wrap";
        }
      });

      setTimeout(renderArtifacts, 1);
    }
  }, [renderArtifacts]);

  return (
    <>
      <pre ref={ref}>
        <span
          className="copy-code-button"
          onClick={() => {
            if (ref.current) {
              copyToClipboard(ref.current.querySelector("code")?.innerText ?? "");
            }
          }}
        ></span>
        {props.children}
      </pre>
      {mermaidCode.length > 0 && <MermaidRenderer code={mermaidCode} key={mermaidCode} />}
      {htmlCode.length > 0 && enableArtifacts && (
        <FullScreen className={clsx("no-dark", styles.html)} right={70}>
          <ArtifactsShareButton
            style={{ position: "absolute", right: 20, top: 10 }}
            getCode={() => htmlCode}
          />
          <IconButton
            style={{ position: "absolute", right: 120, top: 10 }}
            icon={<ReloadButtonIcon />}
            onClick={() => previewRef.current?.reload()}
          />
          <HTMLPreview
            ref={previewRef}
            code={htmlCode}
            autoHeight={!document.fullscreenElement}
            height={!document.fullscreenElement ? 600 : height}
          />
        </FullScreen>
      )}
    </>
  );
}

function CustomCode(props: { children?: React.ReactNode; className?: string }) {
  const mask = useChatStore((state) => state.sessions[state.currentSessionId]?.mask);
  const config = useAppConfig();
  const enableCodeFold = mask?.enableCodeFold !== false && config.enableCodeFold;

  const ref = useRef<HTMLPreElement>(null);
  const [collapsed, setCollapsed] = useState(true);
  const [showToggle, setShowToggle] = useState(false);

  useEffect(() => {
    if (ref.current) {
      const codeHeight = ref.current.scrollHeight;

      setShowToggle(codeHeight > 400);
      ref.current.scrollTop = ref.current.scrollHeight;
    }
  }, [props.children]);

  const toggleCollapsed = () => {
    setCollapsed((collapsed) => !collapsed);
  };
  const renderShowMoreButton = () => {
    if (showToggle && enableCodeFold && collapsed) {
      return (
        <div
          className={clsx("show-hide-button", {
            collapsed,
            expanded: !collapsed,
          })}
        >
          <button onClick={toggleCollapsed}>{Locale.NewChat.More}</button>
        </div>
      );
    }

    return null;
  };

  return (
    <>
      <code
        className={clsx(props?.className)}
        ref={ref}
        style={{
          maxHeight: enableCodeFold && collapsed ? "400px" : "none",
          overflowY: "hidden",
        }}
      >
        {props.children}
      </code>

      {renderShowMoreButton()}
    </>
  );
}

function escapeBrackets(text: string) {
  const pattern = /(```[\s\S]*?```|`.*?`)|\\\[([\s\S]*?[^\\])\\\]|\\\((.*?)\\\)/g;

  return text.replace(pattern, (match, codeBlock, squareBracket, roundBracket) => {
    if (codeBlock) {
      return codeBlock;
    } else if (squareBracket) {
      return `$$${squareBracket}$$`;
    } else if (roundBracket) {
      return `$${roundBracket}$`;
    }

    return match;
  });
}

function tryWrapHtmlCode(text: string) {
  // try add wrap html code (fixed: html codeblock include 2 newline)
  // ignore embed codeblock
  if (text.includes("```")) {
    return text;
  }

  return text
    .replace(
      /([`]*?)(\w*?)([\n\r]*?)(<!DOCTYPE html>)/g,
      (match, quoteStart, lang, newLine, doctype) => {
        return !quoteStart ? "\n```html\n" + doctype : match;
      },
    )
    .replace(
      /(<\/body>)([\r\n\s]*?)(<\/html>)([\n\r]*)([`]*)([\n\r]*?)/g,
      (match, bodyEnd, space, htmlEnd, newLine, quoteEnd) => {
        return !quoteEnd ? bodyEnd + space + htmlEnd + "\n```\n" : match;
      },
    );
}

type MarkdownLinkProps = React.ComponentPropsWithoutRef<"a"> & {
  node?: unknown;
};

function MarkdownLink({ node: _node, href = "", target, ...anchorProps }: MarkdownLinkProps) {
  if (/\.(aac|mp3|opus|wav)$/.test(href)) {
    return (
      <figure>
        <audio controls src={href}></audio>
      </figure>
    );
  }

  if (/\.(3gp|3g2|webm|ogv|mpeg|mp4|avi)$/.test(href)) {
    return (
      <video controls width="99.9%">
        <source src={href} />
      </video>
    );
  }

  const isInternal = /^\/#/i.test(href);
  const linkTarget = isInternal ? "_self" : (target ?? "_blank");

  return <a {...anchorProps} href={href} target={linkTarget} />;
}

function MarkdownContentView(props: { content: string }) {
  const escapedContent = useMemo(() => {
    return tryWrapHtmlCode(escapeBrackets(props.content));
  }, [props.content]);

  return (
    <ReactMarkdown
      remarkPlugins={[RemarkMath, RemarkGfm, RemarkBreaks]}
      rehypePlugins={[
        RehypeKatex,
        [
          RehypeHighlight,
          {
            detect: false,
            ignoreMissing: true,
          },
        ],
      ]}
      components={{
        pre: PreCode,
        code: CustomCode,
        p: (pProps) => <p {...pProps} dir="auto" />,
        a: MarkdownLink,
      }}
    >
      {escapedContent}
    </ReactMarkdown>
  );
}

export const MarkdownContent = React.memo(MarkdownContentView);

function StreamingMarkdown({
  content,
  streaming,
  loading,
}: {
  content: string;
  streaming: boolean;
  loading?: boolean;
}) {
  const end = useEasedLength(content.length, streaming);

  if (loading) {
    return <LoadingIcon />;
  }

  // A UTF-16 slice must not leave a high surrogate at the end.
  const last = content.charCodeAt(end - 1);
  const length = last >= 0xd800 && last <= 0xdbff ? end - 1 : end;

  return <MarkdownContent content={content.slice(0, length)} />;
}

export function Markdown(
  props: {
    content: string;
    streaming?: boolean;
    loading?: boolean;
    fontSize?: number;
    fontFamily?: string;
    parentRef?: RefObject<HTMLDivElement | null>;
    defaultShow?: boolean;
  } & React.DOMAttributes<HTMLDivElement>,
) {
  const mdRef = useRef<HTMLDivElement>(null);

  return (
    <div
      className="markdown-body"
      style={{
        fontSize: `${props.fontSize ?? 14}px`,
        fontFamily: props.fontFamily || "inherit",
      }}
      ref={mdRef}
      onContextMenu={props.onContextMenu}
      onDoubleClickCapture={props.onDoubleClickCapture}
      dir="auto"
    >
      {props.streaming !== undefined ? (
        <StreamingMarkdown
          content={props.content}
          streaming={props.streaming}
          loading={props.loading}
        />
      ) : props.loading ? (
        <LoadingIcon />
      ) : (
        <MarkdownContent content={props.content} />
      )}
    </div>
  );
}
