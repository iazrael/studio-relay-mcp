function EditorIcons() {
  return (
    <svg style={{ display: "none" }} aria-hidden={"true"}>
      <defs>
        <symbol id={"i-back"} viewBox={"0 0 24 24"}>
          <path d={"M14.5 5.5 8 12l6.5 6.5"} />
        </symbol>
        <symbol id={"i-close"} viewBox={"0 0 24 24"}>
          <path d={"M6 6l12 12M18 6 6 18"} />
        </symbol>
        <symbol id={"i-check"} viewBox={"0 0 24 24"}>
          <path d={"M5 12.5l4.6 4.5L19 7.5"} />
        </symbol>
        <symbol id={"i-alert"} viewBox={"0 0 24 24"}>
          <path d={"M12 4.5 21 19H3z"} />
          <path d={"M12 10.2v3.6"} />
          <path d={"M12 16.4v.2"} />
        </symbol>
        <symbol id={"i-lock"} viewBox={"0 0 24 24"}>
          <rect x={"6.5"} y={"10.5"} width={"11"} height={"8.5"} rx={"1.5"} />
          <path d={"M9 10.5V8a3 3 0 0 1 6 0v2.5"} />
        </symbol>
        <symbol id={"i-unlock"} viewBox={"0 0 24 24"}>
          <rect x={"6.5"} y={"10.5"} width={"11"} height={"8.5"} rx={"1.5"} />
          <path d={"M9 10.5V8a3 3 0 0 1 5.8-1"} />
        </symbol>
        <symbol id={"i-up"} viewBox={"0 0 24 24"}>
          <path d={"M12 19V5"} />
          <path d={"m6 11 6-6 6 6"} />
        </symbol>
        <symbol id={"i-down"} viewBox={"0 0 24 24"}>
          <path d={"M12 5v14"} />
          <path d={"m6 13 6 6 6-6"} />
        </symbol>
        <symbol id={"i-undo"} viewBox={"0 0 24 24"}>
          <path d={"M8 5 3.5 9.5 8 14"} />
          <path d={"M3.5 9.5H15a5.5 5.5 0 0 1 0 11H8"} />
        </symbol>
        <symbol id={"i-image-off"} viewBox={"0 0 24 24"}>
          <path d={"M3.5 4.5h17v13h-4"} />
          <path d={"M3.5 15.5 8 11l3.5 3"} />
          <path d={"M20.5 3.5 3.5 20.5"} />
        </symbol>
        <symbol id={"i-audio"} viewBox={"0 0 24 24"}>
          <path d={"M5.5 10.5v3M9.5 7v10M13.5 9v6M17.5 6.5v11"} />
        </symbol>
      </defs>
    </svg>
  );
}
function EditorToolbar() {
  return (
    <header className={"topbar"}>
      <a
        className={"btn btn--ghost ui-press"}
        id={"back-to-library"}
        href={"/index.html"}
      >
        <svg className={"icon"} aria-hidden={"true"}>
          <use href={"#i-back"} />
        </svg>
        {"素材库"}
      </a>
      <h1 className={"topbar__title"} id={"storyboard-nav-title"}>
        {"分镜制作"}
      </h1>
      <span className={"topbar__note"} id={"top-note"}>
        {"内存原型 · 刷新丢失 · 不写工程文件"}
      </span>
      <button
        type={"button"}
        className={"btn ui-press"}
        id={"timeline-open"}
        aria-controls={"timeline"}
        aria-expanded={"false"}
        hidden
      >
        <svg className={"icon"} aria-hidden={"true"} viewBox={"0 0 24 24"}>
          <path d={"M3 5h7v5H3zM14 5h7v5h-7zM3 14h18v5H3z"} />
        </svg>
        {"时间轴"}
      </button>
      <div id={"timeline-nav-actions"} hidden />
      <details id={"storyboard-more"} className={"sb-nav-more"} hidden>
        <summary aria-label={"更多"} title={"更多"}>
          <svg className={"icon"} aria-hidden={"true"} viewBox={"0 0 24 24"}>
            <circle cx={"5"} cy={"12"} r={"1.8"} />
            <circle cx={"12"} cy={"12"} r={"1.8"} />
            <circle cx={"19"} cy={"12"} r={"1.8"} />
          </svg>
        </summary>
        <div className={"sb-nav-menu"}>
          <button type={"button"} className={"btn"} id={"progress-open"}>
            {"制作进度"}
          </button>
          <p id={"project-context"} className={"sb-nav-context"}>
            {"项目"}
          </p>
        </div>
      </details>
    </header>
  );
}
function Editor2() {
  return (
    <div className={"sb-loadstate"} id={"load-state"} hidden>
      <p className={"sb-loadstate__title"} id={"load-state-title"}>
        {"分镜载入失败"}
      </p>
      <p className={"sb-loadstate__detail"} id={"load-state-detail"} />
      <div className={"sb-loadstate__actions"}>
        <button
          type={"button"}
          className={"btn ui-press"}
          id={"load-retry"}
          data-glyph={"refresh"}
        >
          {"重试"}
        </button>
        <a
          className={"btn btn--ghost ui-press"}
          id={"load-back"}
          href={"/index.html"}
        >
          <svg className={"icon"} aria-hidden={"true"}>
            <use href={"#i-back"} />
          </svg>
          {"返回素材库"}
        </a>
      </div>
    </div>
  );
}
function Editor3() {
  return (
    <div className={"sb-banner"} id={"state-banner"} role={"status"} hidden>
      <p className={"sb-banner__text"} id={"banner-text"} />
    </div>
  );
}
function Editor4() {
  return (
    <div className={"sb-shell"}>
      <section className={"sb-list"} aria-label={"分镜列表"}>
        <div className={"sb-list__head"}>
          <p className={"sb-list__title"} id={"list-title"}>
            {"分镜列表"}
          </p>
          <p className={"sb-count"} id={"shot-count"} />
          <div className={"sb-list-actions"}>
            <button
              type={"button"}
              className={"btn btn--primary"}
              id={"plan-shots"}
              data-glyph={"plus"}
              hidden
            >
              {"写分镜"}
            </button>
            <button
              type={"button"}
              className={"btn"}
              id={"add-shot"}
              data-glyph={"film"}
              hidden
            >
              {"从素材开始"}
            </button>
            <button
              type={"button"}
              id={"compact-progress"}
              className={"btn sb-progress-action"}
              hidden
            >
              {"制作进度"}
            </button>
          </div>
        </div>
        <div className={"sb-prepare-next"}>
          <button
            id={"prepare-next"}
            className={"btn btn--primary"}
            type={"button"}
            data-glyph={"film"}
            hidden
          >
            {"准备画面"}
          </button>
        </div>
        <section id={"production-readiness"} hidden aria-label={"制作进度"} />
        <ul className={"sb-shots"} id={"shot-list"} />
      </section>
      <section className={"sb-detail"} aria-label={"镜头详情与编辑"}>
        <div className={"sb-detail__bar"}>
          <button
            type={"button"}
            className={"btn btn--ghost ui-press"}
            id={"back-to-list"}
          >
            <svg className={"icon"} aria-hidden={"true"}>
              <use href={"#i-back"} />
            </svg>
            {"列表"}
          </button>
          <p className={"sb-detail__title"} id={"detail-title"} />
        </div>
        <div className={"sb-workspace"}>
          <section className={"sb-monitor"} aria-label={"镜头预览"}>
            <div className={"sb-monitor__head"}>
              <h2 className={"sb-sec-title"}>{"预览"}</h2>
              <span id={"shot-position"} />
              <button
                className={"btn ui-press"}
                id={"show-meta"}
                data-glyph={"info"}
                aria-controls={"meta"}
                aria-expanded={"false"}
              >
                {"镜头信息"}
              </button>
            </div>
            <div className={"sb-media"} id={"media"} />
            <div className={"sb-transport"}>
              <button
                className={"btn ui-press"}
                id={"prev-shot"}
                aria-label={"上一镜"}
                title={"上一镜"}
              >
                <svg
                  className={"icon"}
                  viewBox={"0 0 24 24"}
                  aria-hidden={"true"}
                >
                  <path d={"M5 5v14M19 5 9 12l10 7Z"} />
                </svg>
              </button>
              <span id={"shot-range"} />
              <button
                className={"btn ui-press"}
                id={"next-shot"}
                aria-label={"下一镜"}
                title={"下一镜"}
              >
                <svg
                  className={"icon"}
                  viewBox={"0 0 24 24"}
                  aria-hidden={"true"}
                >
                  <path d={"M19 5v14M5 5l10 7-10 7Z"} />
                </svg>
              </button>
            </div>
            <dl className={"sb-meta"} id={"meta"} hidden />
          </section>
          <div className={"sb-detail__scroll"} id={"detail-scroll"}>
            <details id={"versions"} className={"sb-versions"} hidden>
              <summary id={"version-summary"} data-glyph={"film"}>
                {"候选版本"}
              </summary>
              <div id={"version-grid"} />
            </details>
            <section id={"shot-review"} hidden />
            <details id={"shot-generation"} hidden>
              <summary data-glyph={"spark"}>{"生成候选视频"}</summary>
              <div className={"generation-body"} />
            </details>
            <form id={"editor"} noValidate>
              <div className={"sb-sec-head"}>
                <h2 className={"sb-sec-title"}>{"编辑镜头"}</h2>
                <span className={"sb-pill"} id={"form-base"}>
                  {"表单基于版本 0"}
                </span>
                <span
                  className={"sb-pill sb-pill--dirty"}
                  id={"form-dirty"}
                  hidden
                >
                  {"表单有未保存输入"}
                </span>
              </div>
              <p className={"sb-lock-note"} id={"lock-note"} hidden>
                <svg className={"icon"} aria-hidden={"true"}>
                  <use href={"#i-lock"} />
                </svg>
                {"已锁定：需显式解锁后才能编辑。"}
              </p>
              <div
                className={"sb-actions sb-shot-actions"}
                role={"group"}
                aria-label={"镜头操作"}
              >
                <button
                  type={"button"}
                  className={"btn ui-press"}
                  id={"toggle-lock"}
                />
                <div
                  className={"sb-order__btns"}
                  role={"group"}
                  aria-label={"排序"}
                >
                  <button
                    type={"button"}
                    className={"btn ui-press"}
                    id={"move-up"}
                  >
                    <svg className={"icon"} aria-hidden={"true"}>
                      <use href={"#i-up"} />
                    </svg>
                    {"上移"}
                  </button>
                  <button
                    type={"button"}
                    className={"btn ui-press"}
                    id={"move-down"}
                  >
                    <svg className={"icon"} aria-hidden={"true"}>
                      <use href={"#i-down"} />
                    </svg>
                    {"下移"}
                  </button>
                </div>
              </div>
              <fieldset className={"sb-fields"} id={"fields"}>
                <legend className={"visually-hidden"}>{"镜头编辑字段"}</legend>
                <div className={"sb-field"}>
                  <label htmlFor={"f-narration"}>{"旁白"}</label>
                  <textarea
                    id={"f-narration"}
                    rows={2}
                    placeholder={"输入该镜旁白，可留空"}
                  />
                </div>
                <div className={"sb-field"}>
                  <label htmlFor={"f-prompt"}>{"提示词"}</label>
                  <textarea
                    id={"f-prompt"}
                    rows={3}
                    placeholder={"输入该镜画面提示词，可留空"}
                  />
                </div>
                <div className={"sb-field"}>
                  <label htmlFor={"f-duration"}>{"目标时长（秒）"}</label>
                  <input
                    type={"number"}
                    id={"f-duration"}
                    min={"0"}
                    step={"any"}
                    inputMode={"decimal"}
                    placeholder={"未知时长"}
                  />
                  <p className={"sb-hint"} id={"duration-hint"} hidden>
                    {
                      "未知时长：原稿没有可用时间，以 0 占位；填正数并保存即可补正。"
                    }
                  </p>
                </div>
                <div className={"sb-field"}>
                  <span className={"sb-field__label"} id={"refs-label"}>
                    {"参考素材"}
                  </span>
                  <button
                    type={"button"}
                    id={"pick-ref"}
                    data-glyph={"image"}
                    className={"btn"}
                    hidden
                  >
                    {"从项目选择素材"}
                  </button>
                  <ul
                    className={"sb-refs"}
                    id={"refs-list"}
                    aria-labelledby={"refs-label"}
                  />
                  <div className={"sb-ref-add"}>
                    <label className={"visually-hidden"} htmlFor={"f-ref"}>
                      {"添加参考素材编号"}
                    </label>
                    <input
                      type={"text"}
                      id={"f-ref"}
                      placeholder={"素材编号，如 mat-1"}
                      autoComplete={"off"}
                      spellCheck={"false"}
                    />
                    <button
                      type={"button"}
                      className={"btn ui-press"}
                      id={"ref-add"}
                      data-glyph={"plus"}
                    >
                      {"添加"}
                    </button>
                  </div>
                  <div className={"sb-ref-links"} id={"ref-links"} hidden>
                    <span className={"sb-field__label"} id={"ref-links-title"}>
                      {"反查"}
                    </span>
                    <p className={"sb-ref-links__hint"} id={"ref-links-hint"} />
                    <ul
                      className={"sb-ref-links__list"}
                      id={"ref-links-list"}
                      aria-labelledby={"ref-links-title"}
                    />
                  </div>
                </div>
              </fieldset>
              <p
                className={"sb-form-error"}
                id={"form-error"}
                role={"alert"}
                hidden
              />
              <details className={"sb-sim"} id={"sim-block"}>
                <summary>{"模拟冲突（仅本页内存）"}</summary>
                <p className={"sb-sim__hint"}>
                  {
                    "假装此镜在其他窗口被修改并推进一个版本，用于验证保存冲突与重读；不发生真实并发，也不写任何文件。"
                  }
                </p>
                <button
                  type={"button"}
                  className={"btn ui-press"}
                  id={"simulate-conflict"}
                >
                  {"模拟其他窗口修改此镜"}
                </button>
              </details>
            </form>
            <section aria-label={"AI 建议（模拟）"} id={"ai-panel"} hidden>
              <div className={"sb-ai__head"}>
                <h2 className={"sb-sec-title"}>{"AI 建议（模拟）"}</h2>
                <span className={"sb-badge sb-badge--warn"}>
                  <svg className={"icon"} aria-hidden={"true"}>
                    <use href={"#i-alert"} />
                  </svg>
                  {"仅模拟数据 · 无真实上游与消费"}
                </span>
              </div>
              <p className={"sb-ai__hint"} id={"ai-hint"}>
                {
                  "针对当前选中镜头比较三条模拟建议：核对发送 → 标记偏好 → 手动带入编辑区 → 手动保存草稿。带入不落盘，可用状态栏撤回。"
                }
              </p>
              <p className={"sb-ai__shot"} id={"ai-shot"} hidden />
              <div className={"sb-ai__form"}>
                <div className={"sb-field"}>
                  <label htmlFor={"ai-intent"}>{"本次意图"}</label>
                  <textarea
                    id={"ai-intent"}
                    maxLength={1000}
                    rows={2}
                    placeholder={"例如：突出主体，保留环境"}
                  />
                </div>
                <div className={"sb-field"}>
                  <label htmlFor={"ai-combination"}>{"可用组合"}</label>
                  <select id={"ai-combination"} />
                </div>
                <div className={"sb-actions"}>
                  <button
                    type={"button"}
                    className={"btn ui-press"}
                    id={"ai-prepare"}
                  >
                    {"查看发送内容"}
                  </button>
                  <button
                    type={"button"}
                    className={"btn btn--primary ui-press"}
                    id={"ai-send"}
                    disabled
                  >
                    {"确认并发送模拟请求"}
                  </button>
                </div>
              </div>
              <p className={"sb-ai__context"} id={"ai-context"} hidden />
              <label
                className={"sb-ai__confirm"}
                id={"ai-confirm-label"}
                hidden
              >
                <input type={"checkbox"} id={"ai-confirmed"} />
                {"我已核对本次模拟发送内容"}
              </label>
              <p
                className={"sb-ai__status"}
                id={"ai-status"}
                role={"status"}
                aria-live={"polite"}
              >
                {"等待核对发送内容（模拟）"}
              </p>
              <div className={"sb-actions"}>
                <button
                  type={"button"}
                  className={"btn btn--ghost ui-press"}
                  id={"ai-refresh"}
                >
                  {"重新核对状态"}
                </button>
              </div>
              <div className={"sb-actions"} id={"ai-actions"} hidden>
                <button
                  type={"button"}
                  className={"btn btn--primary ui-press"}
                  id={"ai-bring"}
                  disabled
                >
                  {"带入编辑区（不保存）"}
                </button>
                <button
                  type={"button"}
                  className={"btn btn--ghost ui-press"}
                  id={"ai-abort"}
                >
                  {"中止请求"}
                </button>
                <button
                  type={"button"}
                  className={"btn btn--ghost ui-press"}
                  id={"ai-reject"}
                >
                  {"拒绝整组"}
                </button>
              </div>
              <ul className={"sb-ai__cards"} id={"ai-suggestions"} />
              <details className={"sb-sim"} id={"ai-sim-box"}>
                <summary>{"模拟异常（仅演示进程内存）"}</summary>
                <p className={"sb-sim__hint"}>
                  {
                    "仅改变本次演示进程的模拟状态，重启演示后恢复；不修改任何文件。"
                  }
                </p>
                <div className={"sb-order__btns"}>
                  <button
                    type={"button"}
                    className={"btn btn--ghost ui-press"}
                    id={"ai-simulate-stale"}
                  >
                    {"模拟镜头变化"}
                  </button>
                  <button
                    type={"button"}
                    className={"btn btn--ghost ui-press"}
                    id={"ai-simulate-quota"}
                  >
                    {"模拟额度耗尽"}
                  </button>
                </div>
              </details>
            </section>
            <section aria-label={"与原稿差异"}>
              <h2 className={"sb-sec-title"}>{"与原稿差异"}</h2>
              <p className={"sb-diff__summary"} id={"diff-summary"} />
              <ul className={"sb-diff__list"} id={"diff-list"} />
            </section>
            <section aria-label={"提示与告警"}>
              <h2 className={"sb-sec-title"}>{"提示与告警"}</h2>
              <ul className={"sb-log__list"} id={"log-list"} />
            </section>
            <p className={"sb-memory-note"} id={"memory-note"}>
              {
                "本页为内存原型：所有修改只存在于当前页面，刷新或关闭后即丢失，原稿与工程文件不会被写入。存在未保存修改时，浏览器会在离开前询问确认。"
              }
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
function Editor5() {
  return (
    <section
      id={"timeline"}
      className={"timeline"}
      aria-label={"时间轴"}
      hidden
    />
  );
}
function Editor6() {
  return (
    <dialog
      id={"readiness-dialog"}
      className={"sb-readiness-dialog"}
      aria-labelledby={"readiness-dialog-title"}
    >
      <header>
        <h2 id={"readiness-dialog-title"}>{"制作进度"}</h2>
        <button
          type={"button"}
          className={"modal-close"}
          id={"readiness-close"}
          aria-label={"关闭制作进度"}
          title={"关闭制作进度"}
          data-glyph={"close"}
        />
      </header>
      <div id={"readiness-dialog-body"} />
    </dialog>
  );
}
function EditorStatus() {
  return (
    <footer className={"sb-statusbar"}>
      <button
        type={"button"}
        className={"btn ui-press"}
        id={"undo"}
        aria-label={"撤回上一步"}
      >
        <svg className={"icon"} aria-hidden={"true"}>
          <use href={"#i-undo"} />
        </svg>
        <span>{"撤回"}</span>
      </button>
      <div className={"sb-state-summary"}>
        <p className={"sb-dirty"} id={"dirty"} />
        <p className={"sb-rev"} id={"revision"} />
      </div>
      <div className={"sb-feedback"}>
        <p className={"sb-status"} id={"status"} role={"status"} />
      </div>
      <button
        type={"button"}
        className={"btn ui-press"}
        id={"reread"}
        data-glyph={"refresh"}
        aria-label={"重读最新"}
        title={"重读最新（放弃本页输入前需确认）"}
        hidden
      >
        <span>{"重读最新"}</span>
      </button>
      <button
        type={"submit"}
        form={"editor"}
        className={"btn ui-press"}
        id={"save"}
        data-glyph={"save"}
        aria-label={"保存草稿"}
        disabled
      >
        {"保存草稿"}
      </button>
    </footer>
  );
}
function Editor8() {
  return (
    <dialog
      className={"sb-dialog"}
      id={"discard"}
      aria-labelledby={"discard-title"}
      aria-describedby={"discard-detail"}
    >
      <p className={"sb-dialog__title"} id={"discard-title"}>
        {"放弃未保存的表单输入？"}
      </p>
      <p className={"sb-dialog__detail"} id={"discard-detail"} />
      <div className={"sb-dialog__actions"}>
        <button
          type={"button"}
          className={"btn ui-press"}
          id={"discard-cancel"}
        >
          {"继续编辑"}
        </button>
        <button
          type={"button"}
          className={"btn btn--primary ui-press"}
          id={"discard-confirm"}
        >
          {"放弃并继续"}
        </button>
      </div>
    </dialog>
  );
}
function Editor9() {
  return (
    <dialog
      className={"sb-dialog"}
      id={"unlock-confirm"}
      aria-labelledby={"unlock-title"}
      aria-describedby={"unlock-detail"}
    >
      <p className={"sb-dialog__title"} id={"unlock-title"}>
        {"确认解锁？"}
      </p>
      <p className={"sb-dialog__detail"} id={"unlock-detail"} />
      <div className={"sb-dialog__actions"}>
        <button type={"button"} className={"btn ui-press"} id={"unlock-cancel"}>
          {"取消"}
        </button>
        <button
          type={"button"}
          className={"btn btn--primary ui-press"}
          id={"unlock-ok"}
        >
          {"确认解锁"}
        </button>
      </div>
    </dialog>
  );
}
function Editor10() {
  return (
    <dialog
      id={"add-shot-dialog"}
      className={"project-create-dialog"}
      aria-labelledby={"add-shot-title"}
    >
      <form id={"add-shot-form"}>
        <h2 id={"add-shot-title"}>{"从素材添加镜头"}</h2>
        <label>
          {"镜头素材"}
          <select id={"shot-source"} required />
        </label>
        <label>
          {"目标时长（秒）"}
          <input
            id={"shot-duration"}
            type={"number"}
            min={"0.2"}
            max={"86400"}
            step={"0.1"}
            defaultValue={"4"}
            required
          />
        </label>
        <p id={"add-shot-status"} role={"status"} />
        <div className={"create-actions"}>
          <button type={"button"} className={"btn"} id={"cancel-add-shot"}>
            {"取消"}
          </button>
          <button
            type={"submit"}
            className={"btn btn--primary"}
            id={"confirm-add-shot"}
          >
            {"添加到草稿"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
function Editor11() {
  return (
    <dialog id={"ref-dialog"} aria-labelledby={"ref-dialog-title"}>
      <header>
        <h2 id={"ref-dialog-title"}>{"选择项目素材"}</h2>
        <button
          className={"modal-close"}
          type={"button"}
          id={"ref-close"}
          aria-label={"关闭"}
          title={"关闭"}
          data-glyph={"close"}
        />
      </header>
      <input
        type={"search"}
        id={"ref-search"}
        placeholder={"搜索文件名或路径"}
        aria-label={"筛选项目素材"}
      />
      <p id={"picker-count"} role={"status"} />
      <div id={"ref-grid"} />
    </dialog>
  );
}
export function EditorMarkup() {
  return (
    <>
      <EditorIcons />
      <EditorToolbar />
      <Editor2 />
      <Editor3 />
      <Editor4 />
      <Editor5 />
      <Editor6 />
      <EditorStatus />
      <Editor8 />
      <Editor9 />
      <Editor10 />
      <Editor11 />
    </>
  );
}
