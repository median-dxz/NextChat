import { useState, useEffect, useRef, useCallback } from "react";
import { ErrorBoundary } from "./error";
import styles from "./resource-list.module.scss";
import { useNavigate } from "react-router";
import { IconButton } from "./button";
import CloseIcon from "../icons/close.svg";
import EyeIcon from "../icons/eye.svg";
import Locale from "../locales";
import { Path } from "../constant";

import { useChatStore } from "../store";

type Item = {
  id: string;
  name: string;
  content: string;
};

export function SearchChatPage() {
  const navigate = useNavigate();

  const chatStore = useChatStore();

  const { sessions, sessionIds } = chatStore;
  const selectSession = chatStore.selectSession;

  const [searchResults, setSearchResults] = useState<Item[]>([]);

  const previousValueRef = useRef<string>("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const doSearch = useCallback(
    (text: string) => {
      const lowerCaseText = text.toLowerCase();
      const results: Item[] = [];

      sessionIds.forEach((id) => {
        const session = sessions[id];
        const fullTextContents: string[] = [];

        Object.values(session.conversation.nodes)
          .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
          .forEach((message) => {
            const content = message.content;

            if (typeof content !== "string" || !content) {
              return;
            }

            const lowerCaseContent = content.toLowerCase();

            // full text search
            let pos = lowerCaseContent.indexOf(lowerCaseText);

            while (pos !== -1) {
              const start = Math.max(0, pos - 35);
              const end = Math.min(content.length, pos + lowerCaseText.length + 35);

              fullTextContents.push(content.substring(start, end));
              pos = lowerCaseContent.indexOf(lowerCaseText, pos + lowerCaseText.length);
            }
          });

        if (fullTextContents.length > 0) {
          results.push({
            id,
            name: session.topic,
            content: fullTextContents.join("... "), // concat content with...
          });
        }
      });

      // sort by length of matching content
      results.sort((a, b) => b.content.length - a.content.length);

      return results;
    },
    [sessionIds, sessions],
  );

  useEffect(() => {
    const intervalId = setInterval(() => {
      if (searchInputRef.current) {
        const currentValue = searchInputRef.current.value;

        if (currentValue !== previousValueRef.current) {
          if (currentValue.length > 0) {
            const result = doSearch(currentValue);

            setSearchResults(result);
          }

          previousValueRef.current = currentValue;
        }
      }
    }, 1000);

    // Cleanup the interval on component unmount
    return () => clearInterval(intervalId);
  }, [doSearch]);

  return (
    <ErrorBoundary>
      <div className={styles["page"]}>
        {/* header */}
        <div className="window-header">
          <div className="window-header-title">
            <div className="window-header-main-title">{Locale.SearchChat.Page.Title}</div>
            <div className="window-header-submai-title">
              {Locale.SearchChat.Page.SubTitle(searchResults.length)}
            </div>
          </div>

          <div className="window-actions">
            <div className="window-action-button">
              <IconButton icon={<CloseIcon />} onClick={() => navigate(-1)} />
            </div>
          </div>
        </div>

        <div className={styles["body"]}>
          <div className={styles["filter"]}>
            {/**搜索输入框 */}
            <input
              type="text"
              className={styles["search-bar"]}
              placeholder={Locale.SearchChat.Page.Search}
              autoFocus
              ref={searchInputRef}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();

                  const searchText = e.currentTarget.value;

                  if (searchText.length > 0) {
                    const result = doSearch(searchText);

                    setSearchResults(result);
                  }
                }
              }}
            />
          </div>

          <div>
            {searchResults.map((item) => (
              <div
                className={styles["item"]}
                key={item.id}
                onClick={() => {
                  navigate(Path.Chat);
                  selectSession(item.id);
                }}
                style={{ cursor: "pointer" }}
              >
                {/** 搜索匹配的文本 */}
                <div className={styles["header"]}>
                  <div className={styles["title"]}>
                    <div className={styles["name"]}>{item.name}</div>
                    {item.content.slice(0, 70)}
                  </div>
                </div>
                {/** 操作按钮 */}
                <div className={styles["actions"]}>
                  <IconButton icon={<EyeIcon />} text={Locale.SearchChat.Item.View} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </ErrorBoundary>
  );
}
