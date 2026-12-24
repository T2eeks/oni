const $ = (id) => document.getElementById(id);
const rub = (n) =>
  new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" }).format(
    Number(n) / 100,
  );
const labels = {
  deposit: "Пополнение",
  withdraw: "Списание",
  transfer: "Перевод",
};
const states = {
  completed: "Исполнено",
  rejected: "Недостаточно средств",
  compensated: "Возврат средств",
  pending: "В обработке",
};
async function api(service, path, token, body) {
  const url = new URL(path, location.href);
  url.port = 3100 + service;
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      Authorization: token ? "Bearer " + token : "",
    },
    method: body ? "POST" : "GET",
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw Error("Ошибка " + response.status + ". Обновите сессию.");
  return response.json();
}
async function create(name) {
  const user = {
    email: crypto.randomUUID() + "@example.org",
    password: crypto.randomUUID(),
  };
  const { id } = await api(1, "/users", null, { ...user, name });
  const { token } = await api(2, "/login", null, user);
  return { id, token };
}
let a, b;
async function refresh() {
  const [one, two, history] = await Promise.all([
    api(1, "/me", a.token),
    api(1, "/me", b.token),
    api(3, "/operations", a.token),
  ]);
  $("a").textContent = rub(one.balance);
  $("b").textContent = rub(two.balance);
  $("history").replaceChildren();
  for (const x of history) {
    const row = document.createElement("div");
    row.className = "entry";
    const text = document.createElement("div"),
      detail = document.createElement("small"),
      sum = document.createElement("b");
    text.textContent = labels[x.kind];
    detail.textContent =
      new Date(x.created_at).toLocaleTimeString("ru-RU") +
      " · " +
      states[x.state];
    if (x.state !== "completed") detail.className = "bad";
    sum.textContent =
      (x.state === "completed" ? (x.kind === "deposit" ? "+" : "−") : "") +
      rub(x.amount);
    text.append(detail);
    row.append(text, sum);
    $("history").append(row);
  }
}
async function execute(kind, amount) {
  const recipient =
    kind === "missing"
      ? crypto.randomUUID()
      : kind === "transfer"
        ? b.id
        : undefined;
  let result = await api(3, "/operations", a.token, {
    requestId: crypto.randomUUID(),
    kind: kind === "missing" ? "transfer" : kind,
    amount,
    recipient,
  });
  while (result.state === "pending") {
    $("message").textContent = states.pending;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    result = await api(3, "/operations/" + result.id, a.token);
  }
  await refresh();
  $("message").textContent = states[result.state];
}
async function run(action) {
  $("send").disabled = true;
  try {
    await action();
    $("send").disabled = false;
  } catch (error) {
    $("message").textContent =
      error.message + " Проверьте сервисы и начните новую сессию.";
  }
}
$("reset").onclick = () => location.reload();
document.querySelector("form").onsubmit = (e) => {
  e.preventDefault();
  run(() =>
    execute($("kind").value, Math.round(Number($("amount").value) * 100)),
  );
};
run(async () => {
  [a, b] = await Promise.all([create("Анна"), create("Борис")]);
  await execute("deposit", 10000);
  $("message").textContent = "Начислено 100 учебных рублей.";
});
