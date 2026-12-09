import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { setupStudentWithClassToday, shift } from "./setup-helpers";

async function axe(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
    `acessibilidade: ${label}`,
  ).toEqual([]);
}

async function axeBothThemes(page: Page, label: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.reload();
    await expect(page.getByRole("main")).toBeVisible();
    await axe(page, `${label} (${scheme})`);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function openSemesters(page: Page) {
  await page.goto("/semestres");
  await expect(page.getByRole("heading", { name: "Semestres", exact: true })).toBeVisible();
}

test("troca o semestre atual, isola Hoje e notas, configura, desativa e apaga", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const today = await setupStudentWithClassToday(page, testInfo, {
    name: "Rui Semestres",
    slug: "semestres",
    subject: "Física",
  });
  const desktop = testInfo.project.name === "desktop";
  const sidebar = page.getByRole("complementary");
  const expectSidebar = async (text: string) => {
    if (desktop) await expect(sidebar.getByText(text, { exact: true })).toBeVisible();
  };

  await openSemesters(page);
  await page.getByLabel("Nome").fill("Novo");
  await page.getByLabel("Início das aulas").fill(shift(today, -10));
  await page.getByLabel("Fim das aulas").fill(shift(today, 100));
  const makeCurrent = page.getByLabel(/Este é o semestre que estou cursando agora/);
  await expect(makeCurrent).not.toBeChecked();
  await expect(
    page.getByText("O semestre atual anterior continuará salvo, porém desativado."),
  ).toBeVisible();
  await makeCurrent.check();
  await page.getByRole("button", { name: "Criar semestre" }).click();
  await expect(page.getByRole("heading", { name: /^Novo/, level: 1 })).toBeVisible();

  await page.goto("/hoje");
  await expect(page.getByRole("main")).not.toContainText("Física");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Nenhuma matéria em Novo" })).toBeVisible();

  await openSemesters(page);
  const currentCard = page.getByRole("main").getByRole("region", { name: "Novo", exact: true });
  await expect(currentCard).toContainText("Semestre atual");
  await expect(currentCard).toContainText("0 matérias");
  const history = page.getByRole("region", { name: "Semestres desativados" });
  const oldCard = history.getByRole("listitem").filter({ hasText: "Atual" });
  await expect(oldCard).toContainText("Desativado");
  await expect(oldCard).toContainText("1 matéria");
  await axeBothThemes(page, "lista de semestres");

  await oldCard.getByRole("button", { name: "Tornar atual: Atual" }).click();
  await expect(
    page.getByRole("main").getByRole("region", { name: "Atual", exact: true }),
  ).toContainText("Semestre atual");
  await expect(
    page
      .getByRole("region", { name: "Semestres desativados" })
      .getByRole("listitem")
      .filter({ hasText: "Novo" }),
  ).toContainText("Desativado");
  await expectSidebar("Atual");
  await page.goto("/hoje");
  await expect(page.getByRole("main")).toContainText("Física");

  await page.goto("/");
  if (desktop) await sidebar.getByRole("link", { name: /^Trocar de semestre/ }).click();
  else await page.getByRole("main").getByRole("link", { name: "Trocar semestre" }).click();
  await expect(page.getByRole("heading", { name: "Semestres", exact: true })).toBeVisible();
  await page
    .getByRole("main")
    .getByRole("region", { name: "Atual", exact: true })
    .getByRole("link", { name: "Configurações" })
    .click();
  const settings = page.getByRole("region", { name: "Configurações do semestre" });
  await expect(settings).toBeVisible();
  await axeBothThemes(page, "configurações do semestre");

  const label = settings.getByLabel("Nome do semestre");
  await label.fill("Novo");
  await settings.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(label).toHaveAttribute("aria-invalid", "true");
  await expect(settings.getByText("Você já tem um semestre com esse nome.")).toBeVisible();
  await label.fill("  Atual 2  ");
  await settings.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(settings.getByText("Alterações salvas.")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Atual 2/, level: 1 })).toBeVisible();

  await page.getByLabel("Nome", { exact: true }).fill("Semana acadêmica");
  await page.getByLabel("Data (ou início)").fill(shift(today, 40));
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();
  await expect(page.getByText("Semana acadêmica")).toBeVisible();
  await settings.getByLabel("Fim das aulas").fill(shift(today, 20));
  await settings.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(settings.getByRole("alert")).toContainText("Ajuste as datas");
  await expect(settings.getByLabel("Fim das aulas")).toHaveAttribute("aria-invalid", "true");
  await settings.getByLabel("Fim das aulas").fill(shift(today, 70));
  await settings.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(settings.getByText("Alterações salvas.")).toBeVisible();

  await settings.getByRole("button", { name: "Desativar semestre" }).click();
  await expect(settings.getByRole("button", { name: "Ativar como semestre atual" })).toBeVisible();
  await expect(settings).toContainText(
    "O semestre atual anterior continuará salvo, porém desativado.",
  );
  await expect(page.getByRole("heading", { level: 1 })).toContainText("desativado");
  await expectSidebar("Nenhum semestre atual.");

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Nenhum semestre ativo" })).toBeVisible();
  await page.goto("/hoje");
  await expect(page.getByRole("main")).not.toContainText("Física");

  await page.goto("/notas");
  const select = page.getByRole("combobox", { name: "Semestre" });
  await expect(page.getByRole("main")).not.toContainText("Física");
  await select.selectOption({ label: "Atual 2 (desativado)" });
  await expect(page.getByTestId("nota-materia").filter({ hasText: "Física" })).toBeVisible();
  await expect(
    page.getByText("Mostrando as notas de Atual 2, um semestre desativado."),
  ).toBeVisible();
  await page.getByTestId("nota-materia").filter({ hasText: "Física" }).click();
  await expect(page.getByRole("heading", { name: "Física", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "← Atual 2" })).toBeVisible();
  await expect(page.getByText("um semestre desativado. Ela não aparece em Hoje")).toBeVisible();

  await page.getByRole("link", { name: "Ativar o semestre" }).click();
  const again = page.getByRole("region", { name: "Configurações do semestre" });
  await again.getByRole("button", { name: "Ativar como semestre atual" }).click();
  await expect(again.getByRole("button", { name: "Desativar semestre" })).toBeVisible();
  await expectSidebar("Atual 2");

  await openSemesters(page);
  await page
    .getByRole("region", { name: "Semestres desativados" })
    .getByRole("link", { name: "Entrar no semestre Novo" })
    .click();
  await expect(page.getByRole("heading", { name: /^Novo/, level: 1 })).toBeVisible();
  const danger = page.getByRole("region", { name: "Apagar semestre" });
  await expect(danger).toContainText("Diferente de desativar");
  await danger.getByRole("button", { name: "Apagar semestre" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Isso não pode ser desfeito.");
  await confirm.getByRole("button", { name: "Cancelar" }).click();
  await expect(confirm).toBeHidden();
  await danger.getByRole("button", { name: "Apagar semestre" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Apagar de vez" }).click();
  await expect(page.getByRole("heading", { name: "Semestres", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Semestres desativados" })).toHaveCount(0);
});
