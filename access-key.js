// 내 노션을 여는 열쇠를 이 기기에만 저장하고, 필요할 때 물어본다. (dev-eng-drill과 my-study-drill이 같은 파일을 쓴다)
// 열쇠 값은 코드에 적지 않는다. 서버(Worker)의 APP_ACCESS_KEY와 같은 값을 화면에서 한 번 넣으면 된다.
(() => {
  "use strict";
  const STORE = document.currentScript.dataset.store;
  let bar = null;

  function read() {
    try { return window.localStorage.getItem(STORE) || ""; } catch { return ""; }
  }

  function make(tag, props, ...children) {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...children);
    return el;
  }

  function ask() {
    const input = make("input", { id: "access-key-input", type: "password", autocomplete: "off", required: true });
    const error = make("p", { className: "access-key-error" });
    error.setAttribute("role", "alert");
    const cancel = make("button", { type: "button", textContent: "닫기" });
    const form = make("form", {},
      make("label", { htmlFor: "access-key-input", textContent: "열쇠" }), input, error,
      make("div", { className: "access-key-actions" }, cancel, make("button", { type: "submit", textContent: "연결하기" })));
    const dialog = make("dialog", { className: "access-key-dialog" }, make("h2", { textContent: "내 노션과 연결" }), form);

    // 앱의 단축키(숫자, R, Space, Enter)가 열쇠를 적는 동안 눌리지 않게 한다
    dialog.addEventListener("keydown", (e) => e.stopPropagation());
    dialog.addEventListener("close", () => dialog.remove());
    cancel.addEventListener("click", () => dialog.close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const key = input.value.trim();
      if (!/^[\x21-\x7e]+$/.test(key)) {
        error.textContent = "열쇠는 띄어쓰기 없는 영문, 숫자, 기호입니다. 다시 확인해 주세요.";
        return;
      }
      try {
        window.localStorage.setItem(STORE, key);
      } catch {
        error.textContent = "이 브라우저가 저장을 막고 있어 열쇠를 기억할 수 없습니다.";
        return;
      }
      window.location.reload();
    });
    document.body.append(dialog);
    dialog.showModal();
  }

  window.AccessKey = {
    has: () => Boolean(read()),
    headers: () => ({ "X-App-Key": read() }),
    /** 연결되지 않았음을 화면 맨 위에 알린다. wrong: 열쇠가 있지만 서버가 거절함 */
    showBar(wrong) {
      bar?.remove();
      const button = make("button", { type: "button", textContent: "열쇠 넣기" });
      button.addEventListener("click", ask);
      bar = make("div", { className: "access-key-bar" },
        make("span", { textContent: wrong ? "열쇠가 맞지 않아 노션과 연결되지 않았습니다. 다시 넣어 주세요." : "예시 자료입니다. 내 노션을 보려면 열쇠를 넣어 주세요." }), button);
      bar.setAttribute("role", "status");
      document.querySelector(".app-shell").prepend(bar);
    },
    hideBar() {
      bar?.remove();
      bar = null;
    },
  };
})();
