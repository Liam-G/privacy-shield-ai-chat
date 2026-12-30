const categoryLabels = {
  names: "People",
  contact: "Email & phone",
  financial: "Bank & cards",
  identity: "Identity & birth dates",
  addresses: "Addresses",
  network: "IP & usernames",
  credentials: "Keys & passwords",
  companies: "Companies & UID"
};

const elements = {
  enabled: document.querySelector("#enabled"),
  failClosed: document.querySelector("#failClosed"),
  blockUploads: document.querySelector("#blockUploads"),
  retention: document.querySelector("#retention"),
  customTerms: document.querySelector("#customTerms"),
  categories: document.querySelector("#categories"),
  summary: document.querySelector("#summary"),
  vaultCard: document.querySelector("#vaultCard"),
  vaultStats: document.querySelector("#vaultStats"),
  scopes: document.querySelector("#scopes"),
  notice: document.querySelector("#notice"),
  save: document.querySelector("#save"),
  clear: document.querySelector("#clear")
};

function message(payload) {
  return chrome.runtime.sendMessage(payload).then((response) => {
    if (!response?.ok) throw new Error(response?.error || "Privacy Shield is unavailable.");
    return response;
  });
}

function notice(text, error = false) {
  elements.notice.textContent = text;
  elements.notice.classList.toggle("error", error);
}

function formatScopeLabel(scope) {
  const [host, ...rest] = String(scope).split(":");
  const suffix = rest.join(":");
  if (!suffix) return host;
  if (suffix.startsWith("tab:")) return `${host} · tab ${suffix.slice(4)}`;
  const shortId = suffix.length > 14 ? `${suffix.slice(0, 12)}…` : suffix;
  return `${host} · ${shortId}`;
}

function renderScopes(vault) {
  const scopes = Array.isArray(vault?.scopes) ? vault.scopes : [];
  elements.scopes.replaceChildren();
  if (!scopes.length) {
    elements.vaultCard.hidden = true;
    return;
  }
  elements.vaultCard.hidden = false;
  elements.vaultStats.textContent = `${vault.total} / ${vault.maxEntries}`;
  for (const item of scopes.slice(0, 12)) {
    const li = document.createElement("li");
    li.className = "scope-item";

    const meta = document.createElement("span");
    meta.className = "scope-meta";
    meta.title = item.scope;
    meta.textContent = `${formatScopeLabel(item.scope)} (${item.count})`;

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "scope-clear";
    clearBtn.textContent = "Clear";
    clearBtn.addEventListener("click", async () => {
      try {
        await message({ type: "CLEAR_MAPPINGS", scope: item.scope });
        notice(`Cleared mappings for ${formatScopeLabel(item.scope)}.`);
        await load();
      } catch (error) {
        notice(error.message, true);
      }
    });

    li.append(meta, clearBtn);
    elements.scopes.appendChild(li);
  }
}

function render(settings, mappings, vault) {
  elements.enabled.checked = settings.enabled;
  elements.failClosed.checked = settings.failClosed;
  elements.blockUploads.checked = settings.blockUploads;
  elements.retention.value = settings.retention;
  elements.customTerms.value = settings.customTerms.join("\n");
  elements.categories.replaceChildren();
  for (const [key, label] of Object.entries(categoryLabels)) {
    const item = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.category = key;
    checkbox.checked = settings.categories[key] !== false;
    item.append(checkbox, document.createTextNode(label));
    elements.categories.appendChild(item);
  }
  const maxEntries = vault?.maxEntries ?? settings.maxVaultEntries ?? 10000;
  elements.summary.textContent = settings.enabled
    ? `Active · ${mappings} / ${maxEntries} mapping${mappings === 1 ? "" : "s"}`
    : "Protection is paused";
  renderScopes(vault);
}

async function load() {
  try {
    const response = await message({ type: "GET_STATUS" });
    render(response.settings, response.mappings, response.vault);
  } catch (error) {
    notice(error.message, true);
  }
}

elements.save.addEventListener("click", async () => {
  const categories = Object.fromEntries(
    [...document.querySelectorAll("[data-category]")].map((checkbox) => [checkbox.dataset.category, checkbox.checked])
  );
  const settings = {
    enabled: elements.enabled.checked,
    failClosed: elements.failClosed.checked,
    blockUploads: elements.blockUploads.checked,
    retention: elements.retention.value,
    customTerms: elements.customTerms.value.split("\n").map((term) => term.trim()).filter(Boolean),
    categories
  };
  try {
    await message({ type: "SAVE_SETTINGS", settings });
    notice("Settings saved. New requests use these rules.");
    await load();
  } catch (error) {
    notice(error.message, true);
  }
});

elements.clear.addEventListener("click", async () => {
  try {
    await message({ type: "CLEAR_MAPPINGS" });
    notice("All local mappings cleared.");
    await load();
  } catch (error) {
    notice(error.message, true);
  }
});

elements.enabled.addEventListener("change", () => {
  elements.summary.textContent = elements.enabled.checked ? "Protection will be enabled after Save" : "Protection will be paused after Save";
});

load();
