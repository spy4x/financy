# Pursekin on Google Play

Everything Play Console asks for when the Android app (`com.pursekin.app`, [android.md](android.md))
is created and listed, ready to paste. Each answer gives its reason, so it can be checked again when
the app changes. The pictures are in [google-play/](google-play/). Uploading a build is in
[docs/android.md](../android.md), "Publish on Google Play".

## Create the app

| Field                | Answer                                                  |
| -------------------- | ------------------------------------------------------- |
| App name             | `Pursekin`                                              |
| Default language     | English (United States), en-US                          |
| App or game          | App                                                     |
| Free or paid         | Free                                                    |
| Category             | Finance                                                 |
| Tags                 | Budgeting, Personal finance (pick the closest offered)  |
| Contact email        | `hi@pursekin.com` (`CONTACT_EMAIL` in `apps/mpa/brand.ts`) |
| Website              | `https://pursekin.com`                                  |
| Phone                | Leave empty                                             |
| Privacy policy       | `https://pursekin.com/privacy`                          |

The privacy policy is English at every language's address, so the one URL serves every listing.

## Store listing texts

Play's limits: the name 30 characters, the short description 80, the full description 4000. Each
block below states its count, measured with `[...text].length` in Deno (code points, as Play
counts). Each language lists the language itself first among the nine. The texts claim only what
the Android app does today: sign-in with a password or an email code (not Google, GitHub or a
passkey), no push notifications, sign-up by invitation (`SIGN_UP=invite`).

### en-US

Name (23):

```text
Pursekin: Family Budget
```

Short description (78):

```text
Your household's money in any mix of currencies, shared live with your family.
```

Full description (1993):

```text
Pursekin is a finance tracker for a person or a family whose money lives in more than one currency. Every account keeps its own currency, and you see one honest total.

• Accounts in any currency, crypto included. Every total shows in your household's main currency, converted at the rate of the day the money moved.
• Income and expenses in a few taps, each with a category and a memo. The original amount stays next to the converted one.
• Transfers between your own accounts, also between two currencies: Pursekin keeps the amount sent and the amount received.
• A monthly limit for each expense category, followed live by everyone in the household.
• The month at a glance: income, spending and what is left.
• Recurring transactions for rent, salary and subscriptions.
• Bank statement import: your bank's CSV, OFX, QIF, CAMT.053 or MT940 file. Check every row, skip duplicates and undo the whole import in one step.
• A shared household: invite your partner or family. Each person signs in with their own login and role, and a change on one phone shows on the others at once.
• Works offline after the first start: entries you add without a network are sent once you are back online.
• The household's owner can export its finances as CSV files at any time.
• Nine languages: English, Russian, Spanish, German, Portuguese, Arabic, French, Japanese and Chinese.

Your data
Pursekin shows no ads and sells no data. Your household's accounts and transactions are for its members: nobody else looks at them unless you ask for help or the law requires it. The privacy policy at pursekin.com/privacy says what is kept and for how long, and you can delete your account in the app.

Open source
Pursekin is free and open source under AGPL-3.0. This app connects to Pursekin's cloud at app.pursekin.com; you can also run Pursekin on your own server and use it in a browser.

Sign-up is by invitation for now. In the app you sign in with your email and password, or with a code sent to your email.
```

### ru-RU

Name (25):

```text
Pursekin: семейный бюджет
```

Short description (68):

```text
Семейный бюджет в разных валютах: все видят одни и те же цифры сразу
```

Full description (1980):

```text
Pursekin — учёт личных финансов для человека или семьи, у которых деньги лежат в разных валютах. Каждый счёт ведётся в своей валюте, а итог вы видите один.

• Счета в любой валюте, включая криптовалюту. Все итоги — в основной валюте семьи, по курсу на день, когда прошла операция.
• Доходы и расходы в пару касаний, с категорией и комментарием. Исходная сумма хранится рядом с пересчитанной.
• Переводы между своими счетами, в том числе в разных валютах: Pursekin сохранит и отправленную, и зачисленную сумму.
• Месячный лимит на каждую категорию расходов, который вся семья видит в реальном времени.
• Месяц одним взглядом: доходы, расходы и сколько осталось.
• Регулярные операции для аренды, зарплаты и подписок.
• Импорт банковской выписки: CSV, OFX, QIF, CAMT.053 или MT940 из вашего банка. Проверьте каждую строку, пропустите дубли и отмените импорт целиком за один шаг.
• Общий бюджет: пригласите партнёра или семью. У каждого свой логин и своя роль, а изменение на одном телефоне сразу появляется на других.
• Работает без сети после первого запуска: записи, добавленные офлайн, отправятся, когда связь вернётся.
• Владелец семьи может в любой момент выгрузить её финансы в CSV.
• Девять языков: русский, английский, испанский, немецкий, португальский, арабский, французский, японский и китайский.

Ваши данные
В Pursekin нет рекламы, и мы не продаём данные. Счета и операции семьи видят её участники; больше никто их не смотрит, если вы сами не попросите о помощи или этого не потребует закон. Политика конфиденциальности на pursekin.com/privacy (на английском) объясняет, что хранится и как долго, а удалить аккаунт можно прямо в приложении.

Открытый код
Pursekin бесплатен и открыт под лицензией AGPL-3.0. Это приложение работает с облаком Pursekin на app.pursekin.com; Pursekin можно также запустить на своём сервере и пользоваться им в браузере.

Регистрация пока только по приглашению. В приложении вы входите по email и паролю или по коду, который придёт на почту.
```

### es-ES

Name (30):

```text
Pursekin: presupuesto familiar
```

Short description (77):

```text
El dinero de tu hogar en varias monedas, compartido al momento con tu familia
```

Full description (2074):

```text
Pursekin es una app de finanzas personales para una persona o una familia cuyo dinero está en más de una moneda. Cada cuenta lleva su propia moneda y tú ves un único total.

• Cuentas en cualquier moneda, cripto incluida. Cada total aparece en la moneda principal de tu hogar, al tipo de cambio del día en que se movió el dinero.
• Ingresos y gastos en pocos toques, con categoría y concepto. El importe original se guarda junto al convertido.
• Transferencias entre tus propias cuentas, también entre dos monedas: Pursekin guarda el importe enviado y el importe recibido.
• Un límite mensual por categoría de gasto, que todo el hogar sigue en directo.
• El mes de un vistazo: ingresos, gastos y lo que queda.
• Movimientos recurrentes para el alquiler, la nómina y las suscripciones.
• Importa el extracto de tu banco en CSV, OFX, QIF, CAMT.053 o MT940. Revisa cada fila, sáltate los duplicados y deshaz la importación en un solo paso.
• Un hogar compartido: invita a tu pareja o a tu familia. Cada persona entra con su propio acceso y su rol, y un cambio en un móvil aparece al momento en los demás.
• Funciona sin conexión tras el primer inicio: lo que anotes sin red se envía cuando vuelvas a tener conexión.
• Quien es propietario del hogar puede exportar sus finanzas en CSV cuando quiera.
• Nueve idiomas: español, inglés, ruso, alemán, portugués, árabe, francés, japonés y chino.

Tus datos
Pursekin no muestra anuncios ni vende datos. Las cuentas y movimientos de tu hogar son para sus miembros: nadie más los mira, salvo que pidas ayuda o lo exija la ley. La política de privacidad (en inglés) en pursekin.com/privacy explica qué se guarda y durante cuánto tiempo, y puedes eliminar tu cuenta desde la app.

Código abierto
Pursekin es gratuito y de código abierto, con licencia AGPL-3.0. Esta app se conecta a la nube de Pursekin en app.pursekin.com; también puedes instalar Pursekin en tu propio servidor y usarlo en el navegador.

Por ahora el registro es solo por invitación. En la app entras con tu correo y contraseña, o con un código que te llega por correo.
```

### de-DE

Name (23):

```text
Pursekin: Haushaltsbuch
```

Short description (77):

```text
Das Geld deines Haushalts in mehreren Währungen, live mit der Familie geteilt
```

Full description (2294):

```text
Pursekin ist ein Haushaltsbuch für eine Person oder eine Familie, deren Geld in mehr als einer Währung liegt. Jedes Konto bleibt in seiner eigenen Währung, und du siehst eine ehrliche Summe.

• Konten in jeder Währung, auch Krypto. Jede Summe erscheint in der Hauptwährung deines Haushalts, umgerechnet zum Kurs des Tages, an dem das Geld floss.
• Einnahmen und Ausgaben mit wenigen Fingertipps, mit Kategorie und Vermerk. Der ursprüngliche Betrag bleibt neben dem umgerechneten erhalten.
• Umbuchungen zwischen deinen eigenen Konten, auch zwischen zwei Währungen: Pursekin speichert den gesendeten und den erhaltenen Betrag.
• Ein monatliches Limit pro Ausgabenkategorie, das der ganze Haushalt live verfolgt.
• Der Monat auf einen Blick: Einnahmen, Ausgaben und was übrig ist.
• Wiederkehrende Buchungen für Miete, Gehalt und Abos.
• Kontoauszug importieren: die CSV-, OFX-, QIF-, CAMT.053- oder MT940-Datei deiner Bank. Prüfe jede Zeile, überspringe Doppelte und mach den ganzen Import in einem Schritt rückgängig.
• Ein gemeinsamer Haushalt: Lade deinen Partner oder deine Familie ein. Jeder meldet sich mit eigenem Login und eigener Rolle an, und eine Änderung auf einem Handy erscheint sofort auf den anderen.
• Funktioniert nach dem ersten Start offline: Was du ohne Netz einträgst, wird gesendet, sobald du wieder online bist.
• Der Eigentümer des Haushalts kann dessen Finanzen jederzeit als CSV exportieren.
• Neun Sprachen: Deutsch, Englisch, Russisch, Spanisch, Portugiesisch, Arabisch, Französisch, Japanisch und Chinesisch.

Deine Daten
Pursekin zeigt keine Werbung und verkauft keine Daten. Die Konten und Buchungen deines Haushalts sind für seine Mitglieder: Niemand sonst sieht sie an, außer du bittest um Hilfe oder das Gesetz verlangt es. Die Datenschutzerklärung (auf Englisch) unter pursekin.com/privacy sagt, was gespeichert wird und wie lange, und dein Benutzerkonto kannst du in der App löschen.

Open Source
Pursekin ist kostenlos und Open Source unter AGPL-3.0. Diese App verbindet sich mit Pursekins Cloud unter app.pursekin.com; du kannst Pursekin auch auf deinem eigenen Server betreiben und im Browser nutzen.

Die Registrierung läuft vorerst nur auf Einladung. In der App meldest du dich mit E-Mail und Passwort an oder mit einem Code, den du per E-Mail bekommst.
```

### pt-BR

Name (29):

```text
Pursekin: finanças da família
```

Short description (71):

```text
O dinheiro da família em várias moedas, compartilhado na hora com todos
```

Full description (2088):

```text
O Pursekin é um app de controle financeiro para uma pessoa ou uma família com dinheiro em mais de uma moeda. Cada conta fica na própria moeda, e você vê um único total.

• Contas em qualquer moeda, cripto incluída. Todos os totais aparecem na moeda principal da família, convertidos pela cotação do dia em que o dinheiro se moveu.
• Receitas e despesas em poucos toques, com categoria e descrição. O valor original fica guardado ao lado do convertido.
• Transferências entre suas próprias contas, também entre duas moedas: o Pursekin guarda o valor enviado e o valor recebido.
• Um limite mensal para cada categoria de despesa, que toda a família acompanha em tempo real.
• O mês num relance: receitas, despesas e o que resta.
• Lançamentos recorrentes para aluguel, salário e assinaturas.
• Importe o extrato do seu banco em CSV, OFX, QIF, CAMT.053 ou MT940. Confira cada linha, pule duplicados e desfaça a importação inteira de uma vez.
• Uma família compartilhada: convide seu parceiro ou sua família. Cada pessoa entra com seu próprio login e papel, e uma mudança em um celular aparece na hora nos outros.
• Funciona offline depois da primeira abertura: o que você registrar sem rede é enviado quando a conexão voltar.
• O dono da família pode exportar as finanças em CSV a qualquer momento.
• Nove idiomas: português, inglês, russo, espanhol, alemão, árabe, francês, japonês e chinês.

Seus dados
O Pursekin não mostra anúncios e não vende dados. As contas e os lançamentos da sua família são para os membros dela: ninguém mais os vê, a não ser que você peça ajuda ou a lei exija. A política de privacidade (em inglês) em pursekin.com/privacy explica o que é guardado e por quanto tempo, e você pode excluir sua conta no próprio app.

Código aberto
O Pursekin é gratuito e de código aberto, sob a licença AGPL-3.0. Este app se conecta à nuvem do Pursekin em app.pursekin.com; você também pode rodar o Pursekin no seu próprio servidor e usá-lo no navegador.

Por enquanto, o cadastro é só por convite. No app, você entra com e-mail e senha, ou com um código enviado para o seu e-mail.
```

### ar

Name (24):

```text
Pursekin: ميزانية الأسرة
```

Short description (55):

```text
أموال أسرتك بعدة عملات، مشتركة مع العائلة وتتحدّث فورًا
```

Full description (1717):

```text
Pursekin تطبيق لإدارة الأموال الشخصية لفرد أو أسرة تتوزع أموالها على أكثر من عملة. يحتفظ كل حساب بعملته، وترى أنت مجموعًا واحدًا.

• حسابات بأي عملة، بما فيها العملات المشفّرة. يظهر كل مجموع بالعملة الأساسية لأسرتك، محوّلًا بسعر صرف اليوم الذي تحرّك فيه المال.
• سجّل الدخل والمصروفات بلمسات قليلة، مع الفئة والبيان. يبقى المبلغ الأصلي محفوظًا بجانب المبلغ المحوَّل.
• تحويلات بين حساباتك، حتى بين عملتين مختلفتين: يحتفظ Pursekin بالمبلغ المرسل والمبلغ المستلم معًا.
• حد شهري لكل فئة من المصروفات، تتابعه الأسرة كلها لحظة بلحظة.
• الشهر في نظرة واحدة: الدخل والمصروفات والمتبقي.
• معاملات متكررة للإيجار والراتب والاشتراكات.
• استورد كشف حسابك البنكي بصيغة CSV أو OFX أو QIF أو CAMT.053 أو MT940. راجع كل سطر، وتخطَّ المكرر، وتراجع عن الاستيراد كله بخطوة واحدة.
• أسرة مشتركة: ادعُ شريكك أو عائلتك. يدخل كل شخص بحساب مستخدم ودور خاصين به، ويظهر أي تغيير على هاتف فورًا على الهواتف الأخرى.
• يعمل دون اتصال بعد التشغيل الأول: ما تسجّله دون شبكة يُرسَل عند عودة الاتصال.
• يستطيع مالك الأسرة تصدير بياناتها المالية بصيغة CSV في أي وقت.
• تسع لغات: العربية والإنجليزية والروسية والإسبانية والألمانية والبرتغالية والفرنسية واليابانية والصينية.

بياناتك
لا يعرض Pursekin إعلانات ولا يبيع البيانات. حسابات الأسرة ومعاملاتها لأعضائها: لا يطّلع عليها أحد غيرهم إلا إذا طلبت المساعدة أو اقتضى القانون ذلك. توضح سياسة الخصوصية (بالإنجليزية) على pursekin.com/privacy ما يُحفظ ومدة حفظه، ويمكنك حذف حساب المستخدم الخاص بك من داخل التطبيق.

مفتوح المصدر
Pursekin مجاني ومفتوح المصدر بترخيص AGPL-3.0. يتصل هذا التطبيق بسحابة Pursekin على app.pursekin.com، ويمكنك أيضًا تشغيل Pursekin على خادمك الخاص واستخدامه في المتصفح.

التسجيل حاليًا بالدعوة فقط. تسجّل الدخول في التطبيق ببريدك الإلكتروني وكلمة المرور، أو برمز يصلك على بريدك.
```

### fr-FR

Name (26):

```text
Pursekin : budget familial
```

Short description (75):

```text
L’argent du foyer dans plusieurs devises, partagé en direct avec la famille
```

Full description (2261):

```text
Pursekin est une app de finances personnelles pour une personne ou une famille dont l’argent est dans plusieurs devises. Chaque compte garde sa devise, et vous voyez un seul total.

• Des comptes dans n’importe quelle devise, crypto comprise. Chaque total s’affiche dans la devise principale du foyer, au taux du jour où l’argent a bougé.
• Revenus et dépenses en quelques gestes, avec une catégorie et un libellé. Le montant d’origine est gardé à côté du montant converti.
• Des virements entre vos propres comptes, même entre deux devises : Pursekin garde le montant envoyé et le montant reçu.
• Un plafond mensuel par catégorie de dépense, suivi en direct par tout le foyer.
• Le mois d’un coup d’œil : revenus, dépenses et ce qui reste.
• Des opérations récurrentes pour le loyer, le salaire et les abonnements.
• Importez le relevé de votre banque en CSV, OFX, QIF, CAMT.053 ou MT940. Vérifiez chaque ligne, écartez les doublons et annulez l’import en une fois.
• Un foyer partagé : invitez votre conjoint ou votre famille. Chacun se connecte avec son propre identifiant et son rôle, et une modification sur un téléphone apparaît aussitôt sur les autres.
• Fonctionne hors ligne après le premier lancement : ce que vous saisissez sans réseau est envoyé dès le retour de la connexion.
• Le propriétaire du foyer peut exporter ses finances en CSV à tout moment.
• Neuf langues : français, anglais, russe, espagnol, allemand, portugais, arabe, japonais et chinois.

Vos données
Pursekin n’affiche aucune publicité et ne vend aucune donnée. Les comptes et les opérations du foyer sont pour ses membres : personne d’autre ne les consulte, sauf si vous demandez de l’aide ou si la loi l’exige. La politique de confidentialité (en anglais) sur pursekin.com/privacy dit ce qui est gardé et combien de temps, et vous pouvez supprimer votre compte dans l’app.

Open source
Pursekin est gratuit et open source, sous licence AGPL-3.0. Cette app se connecte au cloud de Pursekin sur app.pursekin.com ; vous pouvez aussi installer Pursekin sur votre propre serveur et l’utiliser dans un navigateur.

Pour l’instant, l’inscription se fait uniquement sur invitation. Dans l’app, vous vous connectez avec votre e-mail et votre mot de passe, ou avec un code reçu par e-mail.
```

### ja-JP

Name (17):

```text
Pursekin：複数通貨の家計簿
```

Short description (31):

```text
複数の通貨で動くお金を一つの家計簿に。家族とリアルタイムで共有
```

Full description (1009):

```text
Pursekin は、お金が複数の通貨にまたがる個人や家族のための家計簿アプリです。口座はそれぞれの通貨のまま、合計は一つにまとめて表示します。

・どの通貨の口座も、暗号資産も登録できます。すべての合計を世帯の基準通貨で表示し、お金の動いた日の為替レートで換算します。
・収入と支出は数タップで記録。カテゴリと摘要も付けられます。元の金額は換算後の金額と並べて残ります。
・自分の口座の間の振替も、通貨が違っても記録できます。Pursekin は送金額と受取額の両方を残します。
・支出カテゴリごとに月の上限を設定し、世帯の全員でリアルタイムに確認できます。
・今月の収入、支出、残りがひと目でわかります。
・家賃、給料、サブスクは定期取引として登録できます。
・銀行の CSV、OFX、QIF、CAMT.053、MT940 ファイルを取り込めます。1 行ずつ確認し、重複はスキップ、インポート全体も 1 回で取り消せます。
・世帯を共有：パートナーや家族を招待できます。一人ひとりが自分のアカウントと役割でサインインし、一台のスマホでの変更がすぐに他の端末にも表示されます。
・初回の起動後はオフラインでも使えます。通信のないときに記録した内容は、つながったときに送信されます。
・世帯のオーナーはいつでも家計のデータを CSV で書き出せます。
・9 か国語に対応：日本語、英語、ロシア語、スペイン語、ドイツ語、ポルトガル語、アラビア語、フランス語、中国語。

データについて
Pursekin には広告がなく、データを販売することもありません。世帯の口座と取引はメンバーのためのものです。サポートを依頼された場合や法律で求められた場合を除き、他の人が見ることはありません。何をどれだけの期間保存するかは pursekin.com/privacy のプライバシーポリシー（英語）に記載しています。アカウントはアプリ内で削除できます。

オープンソース
Pursekin は無料のオープンソースソフトウェアです（AGPL-3.0）。このアプリは app.pursekin.com の Pursekin クラウドに接続します。自分のサーバーで Pursekin を動かし、ブラウザで使うこともできます。

現在、新規登録は招待制です。アプリではメールアドレスとパスワード、またはメールに届くコードでサインインします。
```

### zh-CN

Name (16):

```text
Pursekin：多币种家庭记账
```

Short description (19):

```text
多币种家庭记账，全家共享，改动实时同步
```

Full description (752):

```text
Pursekin 是一款记账应用，适合资金分布在多种货币中的个人或家庭。每个账户保留自己的币种，你看到的是一个统一的总额。

• 支持任意币种的账户，包括加密货币。所有合计都按资金变动当天的汇率换算成家庭的本位币。
• 轻点几下即可记录收入和支出，并附上分类和备注。原始金额与换算后的金额一起保存。
• 记录你自己账户之间的转账，跨币种也可以：Pursekin 会同时保存转出金额和到账金额。
• 为每个支出分类设置每月限额，全家实时查看。
• 一眼看清本月：收入、支出和剩余。
• 用定期交易记录房租、工资和订阅。
• 导入银行导出的 CSV、OFX、QIF、CAMT.053 或 MT940 文件。逐行核对，跳过重复，整次导入一步撤销。
• 家庭共享：邀请伴侣或家人加入。每个人用自己的账号和角色登录，一部手机上的改动会立即出现在其他手机上。
• 首次启动后可离线使用：断网时记下的内容会在恢复连接后发送。
• 家庭的所有者可以随时把账目导出为 CSV。
• 支持九种语言：简体中文、英语、俄语、西班牙语、德语、葡萄牙语、阿拉伯语、法语和日语。

你的数据
Pursekin 没有广告，也不出售数据。家庭的账户和交易只供家庭成员查看：除非你请求帮助或法律要求，其他人不会查看。pursekin.com/privacy 上的隐私政策（英文）说明了保存哪些数据、保存多久。你可以在应用内删除自己的账号。

开源
Pursekin 免费且开源，采用 AGPL-3.0 许可证。此应用连接 app.pursekin.com 上的 Pursekin 云服务；你也可以在自己的服务器上运行 Pursekin，并在浏览器中使用。

目前仅限受邀注册。在应用中，你可以用邮箱和密码登录，或使用发送到邮箱的验证码登录。
```

## Graphics

| Play field                 | File                                          | Size, format                      |
| -------------------------- | --------------------------------------------- | --------------------------------- |
| App icon                   | `google-play/icon-512.png`                    | 512×512, 32-bit PNG with alpha    |
| Feature graphic            | `google-play/feature-graphic.png`             | 1024×500, PNG without alpha       |
| Phone screenshots, in order | `google-play/phone-1-overview.png` to `phone-6-members.png` | 1080×1920 (9:16), PNG |

The icon is a full-bleed square: Play cuts its own rounded corners, and the wallet sits well inside
them. The feature graphic carries no words other than the name, so every language's listing can use
it. The screenshots show the app in English, in the light theme, with the sample household:
overview, accounts, transactions, budgets, the transfer editor and the household's members.

### Make them again

The icon and the feature graphic come from the logo, `apps/spa/public/favicon.svg`, and the Geist
font the SPA ships. Run this from the repository root with ImageMagick 7; a rerun writes the same
bytes:

```bash
logo=apps/spa/public/favicon.svg
out=docs/pursekin/google-play
font=apps/spa/public/fonts/geist-sans.var.woff2
png=(-strip -define png:exclude-chunks=date,time)
# The white wallet alone (the logo without its blue square) over the brand blue, edge to edge.
sed '/<rect/d' "$logo" | magick -background '#1853C6' -density 1536 svg:- -resize 512x512 \
  "${png[@]}" PNG32:"$out/icon-512.png"
# The wallet and the name side by side, centred on the brand blue.
sed '/<rect/d' "$logo" | magick -background none -density 900 svg:- -resize 300x300 \
  \( -density 72 -fill white -font "$font" -pointsize 132 label:Pursekin \) -gravity center +append -trim +repage \
  \( -size 1024x500 xc:'#1853C6' \) +swap -composite -alpha off "${png[@]}" \
  PNG24:"$out/feature-graphic.png"
```

The screenshots come from the screenshot script, against the development stack
([apps/mpa/screenshots/README.md](../../apps/mpa/screenshots/README.md)): start it with
`deno task proxy:start` and `deno task dev` from the repository root, then run
`deno task screenshots --play` from `apps/mpa`. It photographs each screen on a 432×768 phone at
device scale 2.5, with dates as dd/mm/yyyy, and writes `phone-<n>-<screen>.png` here. Look at every picture before you commit
it.

## App content

### Privacy policy

`https://pursekin.com/privacy`.

### App access

All or some functionality is restricted: everything needs an account, and sign-up is by invitation.
Before submitting, the owner creates an account for Play's reviewers on app.pursekin.com and puts its
email and password in Play Console, "App access", with this note:

```text
Sign in with the email and password above. The account belongs to a household with sample accounts and transactions. No other step is needed.
```

The reviewer's credentials go only into Play Console, never into this repository.

### Ads

No, the app contains no ads. Nothing in the SPA loads an ad network, and the privacy policy says so
(`#processors`).

### Content rating

Fill in the IARC questionnaire with these answers:

| Question                                                        | Answer | Why                                                                                           |
| --------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------- |
| Category                                                        | All other app types (a utility, not a game, social or news app) | It records a household's money.               |
| Violence, fear, sexuality, nudity, crude humour, language       | No     | The app shows only its own screens and the household's entries.                               |
| Controlled substances (drugs, alcohol, tobacco)                 | No     | None are shown or referenced.                                                                  |
| Gambling, simulated gambling                                    | No     | None.                                                                                          |
| Users can interact or exchange content                          | Yes    | Members of one household see each other's entries and memos. Only people invited into that household see them; there is no public profile, chat or feed. |
| Shares the user's location with other users                     | No     | The app reads no location.                                                                     |
| Allows purchases of digital goods                               | Yes    | The household's subscription is sold in the app's Billing tab (see "Before the first upload"). |
| Unrestricted internet access (a browser)                        | No     | The app opens only app.pursekin.com; any other address opens in the phone's browser (docs/android.md, "Known gaps"). |

### Target audience and content

- Target age groups: 18 and over only. The app handles a household's money and is not made for
  children.
- Could the app appeal to children unintentionally: No. It has no characters, games or child themes.

### Other declarations

- News app: No.
- Health app: No.
- Government app: No.
- Financial features: Pursekin tracks money people enter or import; it holds no money, makes no
  payments, gives no loans and trades nothing. Choose the option that says the app provides none of
  the listed financial services; if the form lists budgeting or personal finance management, choose
  that alone.

## Data safety

What the Android app's user, through the app, sends to Pursekin's cloud. The app is the SPA in a
webview, so it sends what the SPA sends. Play counts data a service provider handles for the app
(Stripe, the mail provider, the rate sources) as collected, not shared, and data a person sends on
purpose to another service (the Telegram bot they link) as not shared.

### Overview questions

| Question                                                       | Answer | Why                                                                                                                                  |
| -------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Does the app collect or share any required user data types?    | Yes    | An account needs an email address, and the app stores the finances people enter.                                                     |
| Is all collected data encrypted in transit?                    | Yes    | The app talks only to `https://app.pursekin.com` (privacy policy, `#protection`).                                                    |
| Which ways of creating an account does the app support?        | Username (email) and password; other: a code sent by email | Sign-in with Google, GitHub or a passkey does not work in the app (docs/android.md, "Known gaps"). |
| Can users ask for their data to be deleted?                    | Yes    | Profile → Delete account → Delete my account (`/profile/danger-zone`), or by email to privacy@pursekin.com (privacy policy: the in-app path in `#rights`, the address in `#changes`). |
| Delete-account URL                                             | `https://pursekin.com/privacy` | Play needs a web page that names the app and says how to delete an account. The whole page is needed: `#rights` gives the in-app path, and `#changes` gives the email address for a request without the app. |
| Can users ask to delete some data without deleting the account? | Yes   | Every entry, account, category and household can be deleted in the app (privacy policy, `#retention`).                                |
| Is any data shared with third parties?                         | No     | Pursekin sells nothing and shows no ads; the companies it uses are service providers (privacy policy, `#processors`).                 |
| Independent security review                                    | No     |                                                                                                                                      |
| Committed to Play's Families policy                            | No     | The app is for adults.                                                                                                               |

### Data types

Each collected type is processed on the server, not only on the phone, is not ephemeral, and is not
shared.

| Data type                                    | Collected | Required or optional | Purposes                                    | Why, and where                                                                                                                                                                                       |
| -------------------------------------------- | --------- | -------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Personal info: Name                          | Yes       | Optional             | App functionality, Account management       | A person's name, if they add it; household members see it (`#stores`, "Your account").                                                                                                                |
| Personal info: Email address                 | Yes       | Required             | App functionality, Account management, Developer communications | Sign-in, sign-in codes and invitations by email; the mail provider delivers them (`#processors`).                                                                    |
| Personal info: User IDs                      | Yes       | Required             | App functionality, Account management       | The account's number (the `user_id` cookie, `#cookies`), and the Telegram account's id if the person links the bot (`#stores`, "Connections").                                                       |
| Personal info: Address, phone, race, politics, religion, sexual orientation, other | No | | | Never asked for.                                                                                                                                                                                      |
| Financial info: User payment info            | No        |                      |                                             | Stripe takes the card on its own page; Pursekin keeps only Stripe's customer and subscription numbers, never the card (`#stores`, "Payments").                                                       |
| Financial info: Purchase history             | Yes       | Optional             | App functionality, Account management       | The household's plan and Stripe's subscription number, only for a household that subscribes.                                                                                                         |
| Financial info: Credit score                 | No        |                      |                                             | Never asked for.                                                                                                                                                                                      |
| Financial info: Other financial info         | Yes       | Optional             | App functionality                           | Accounts, balances, transactions, transfers, budgets, recurring transactions and savings goals that people enter or import (`#stores`, "Your finances"). Exchange-rate sources receive only currency codes and dates. |
| Location: Approximate, precise               | No        |                      |                                             | The app reads no location. IP addresses are kept in sign-in records for security (see App activity), not used to locate anyone.                                                                       |
| Web browsing history                         | No        |                      |                                             | The app opens no other sites.                                                                                                                                                                         |
| Messages: Emails, SMS, other in-app messages | No        |                      |                                             | There is no messaging between people; the app's own notifications are not a person's messages.                                                                                                       |
| Photos and videos: Photos                    | Yes       | Optional             | App functionality                           | A profile picture, and pictures a household uploads (`#stores`, `#who-sees`).                                                                                                                        |
| Photos and videos: Videos                    | No        |                      |                                             | The app accepts no videos.                                                                                                                                                                            |
| Audio                                        | No        |                      |                                             | The app records no sound.                                                                                                                                                                             |
| Files and docs                               | Yes       | Optional             | App functionality                           | A bank statement a person uploads, deleted once its import is saved or within two days (`#stores`, "Imports"), and files a household uploads.                                                         |
| Calendar, Contacts                           | No        |                      |                                             | The app reads neither.                                                                                                                                                                                |
| App activity: App interactions               | Yes       | Required             | App functionality, Fraud prevention, security and compliance | Each sign-in with time, IP address and user agent, the devices signed in, and the household's activity log of who changed what (`#stores`).                                                 |
| App activity: In-app search history          | No        |                      |                                             | Search runs on the phone, in the app's local copy; what is typed is never sent (`#cookies`).                                                                                                          |
| App activity: Installed apps, other actions  | No        |                      |                                             | Not read.                                                                                                                                                                                             |
| App activity: Other user-generated content   | Yes       | Optional             | App functionality                           | Memos, the names of accounts, categories and households.                                                                                                                                             |
| App info and performance: Crash logs         | No        |                      |                                             | Production sends no browser error reports: `https://app.pursekin.com/config.json` carries no error-report address. Change this answer if `SPA_ERROR_REPORT_DSN` is set.                              |
| App info and performance: Diagnostics        | Yes       | Required             | App functionality                           | The server keeps request logs and metrics, with IP addresses, to run and fix the service (`#website`).                                                                                                |
| Device or other IDs                          | No        |                      |                                             | No advertising id or hardware id is read. The device list keeps a name made from the user agent and a shortened IP address (`#stores`), which identify no device.                                    |
| Health and fitness                           | No        |                      |                                             | None.                                                                                                                                                                                                 |

Statement reading with AI (DeepSeek, or the household's own provider) is off unless a household
turns it on, and it receives a masked sample with every letter and digit replaced (`#ai`): it names
no person and holds none of the household's data, so it adds no data type.

## Before the first upload

1. Follow [docs/android.md](../android.md), "Publish on Google Play": the developer account, the
   upload key, the signed bundle and Play App Signing.
2. `versionCode` in `apps/android/android/app/build.gradle` is `1` for the first upload; raise it
   for every upload after that.
3. Create the reviewer account and fill in "App access" (above).
4. **The Billing tab is still in the Android app.** Play requires its own billing for a digital
   subscription sold inside an app. The iOS app already hides every price, plan and Billing link
   (`apps/spa/src/ios-app.ts`); the Android app does not yet. Until it does, expect a review to
   refuse the app or ask for Play's billing, and answer "Allows purchases of digital goods" with Yes.
5. Read "Known gaps" in [docs/android.md](../android.md): Play may refuse an app that only shows a
   website.
