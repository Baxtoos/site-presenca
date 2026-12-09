import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { setupStudentWithClassToday } from "./setup-helpers";

async function axe(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
    `acessibilidade: ${label}`,
  ).toEqual([]);
}

async function openSubject(page: Page, name: string) {
  await page.goto("/");
  await page
    .getByRole("main")
    .getByRole("link", { name: new RegExp(name) })
    .first()
    .click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

async function closeWith(page: Page, average: string) {
  await page.getByRole("button", { name: "Encerrar matéria" }).click();
  const dialog = page.getByRole("dialog", { name: /^Encerrar / });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Média final (0 a 10)").fill(average);
  return dialog;
}

test("encerra aprovado com comemoração única, sai de Hoje, mantém no semestre e reabre", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await setupStudentWithClassToday(page, testInfo, {
    name: "Bia Encerra",
    slug: "encerra",
    subject: "Química",
  });
  await openSubject(page, "Química");

  const trigger = page.getByRole("button", { name: "Encerrar matéria" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Encerrar Química" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Presença")).toBeVisible();
  await expect(dialog.getByTestId("resultado-previsto")).toContainText(
    "Informe a média final para ver o resultado.",
  );
  await expect(dialog.getByRole("button", { name: "Encerrar matéria" })).toBeDisabled();
  await axe(page, "diálogo de encerrar");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  const again = await closeWith(page, "8,5");
  await expect(again.getByTestId("resultado-previsto")).toContainText("Aprovado");
  await again.getByRole("button", { name: "Encerrar matéria" }).click();

  const result = page.getByTestId("resultado-final");
  await expect(result).toHaveAttribute("data-outcome", "aprovado");
  await expect(result).toContainText("Aprovado! Parabéns.");
  await expect(result).toContainText("média final 8,5 de 10");
  await expect(page.getByTestId("confete")).toBeAttached();
  await axe(page, "matéria aprovada");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(page.getByTestId("resultado-final")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await axe(page, "matéria aprovada (tema escuro)");
  await page.emulateMedia({ colorScheme: "light" });

  await page.reload();
  await expect(page.getByTestId("resultado-final")).toContainText("Aprovado! Parabéns.");
  await expect(page.getByTestId("confete")).toHaveCount(0);
  await page.getByRole("button", { name: "Celebrar novamente" }).click();
  await expect(page.getByTestId("confete")).toBeAttached();

  await page.goto("/hoje");
  await expect(page.getByRole("main")).not.toContainText("Química");
  await page.goto("/");
  const card = page
    .getByRole("main")
    .getByRole("link", { name: /Química/ })
    .first();
  await expect(card.getByTestId("selo-encerramento")).toHaveText("Aprovado");
  await expect(card).toContainText("Média final 8,5.");

  await card.click();
  await page.getByRole("button", { name: "Reabrir matéria" }).click();
  await expect(page.getByTestId("resultado-final")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Encerrar matéria" })).toBeVisible();
  await page.goto("/hoje");
  await expect(page.getByRole("main")).toContainText("Química");
});

test("em recuperação mostra o necessário e a nota da recuperação conclui aprovado", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await setupStudentWithClassToday(page, testInfo, {
    name: "Caio Recupera",
    slug: "recupera",
    subject: "Biologia",
  });
  await openSubject(page, "Biologia");
  const dialog = await closeWith(page, "5");
  await expect(dialog.getByTestId("resultado-previsto")).toContainText("Em recuperação");
  await expect(dialog.getByTestId("resultado-previsto")).toContainText(
    "Precisa de 7 na recuperação.",
  );
  await dialog.getByRole("button", { name: "Encerrar matéria" }).click();

  const result = page.getByTestId("resultado-final");
  await expect(result).toHaveAttribute("data-outcome", "recuperacao");
  await expect(result).toContainText("Na recuperação, você precisa de 7.");
  await expect(page.getByTestId("confete")).toHaveCount(0);
  await axe(page, "matéria em recuperação");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(result).toBeVisible();
  await page.waitForLoadState("networkidle");
  await axe(page, "matéria em recuperação (tema escuro)");
  await page.emulateMedia({ colorScheme: "light" });

  await page.getByLabel("Lançar nota da recuperação").fill("7");
  await page.getByRole("button", { name: "Concluir matéria" }).click();
  await expect(result).toHaveAttribute("data-outcome", "aprovado");
  await expect(result).toContainText("Nota da recuperação: 7.");
  await expect(page.getByTestId("confete")).toBeAttached();
});

test("com movimento reduzido, aprova sem confete e sem botão de celebrar", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setupStudentWithClassToday(page, testInfo, {
    name: "Davi Calmo",
    slug: "calmo",
    subject: "Geografia",
  });
  await openSubject(page, "Geografia");
  const dialog = await closeWith(page, "9");
  await dialog.getByRole("button", { name: "Encerrar matéria" }).click();
  await expect(page.getByTestId("resultado-final")).toHaveAttribute("data-outcome", "aprovado");
  await expect(page.getByTestId("confete")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Celebrar novamente" })).toHaveCount(0);
});
