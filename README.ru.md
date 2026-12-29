# tron-mock-node: тесты платежей TRON без тестовой сети

[English](README.md) | Русский

Ваш код отправляет USDT в сети TRON. Что он сделает, если отправка завершилась по тайм-ауту, а узел перевод принял? Если перевод принят, но в блок так и не попал? Если TronGrid ответил 429 или перевод закончился `OUT_OF_ENERGY`?

В тестовых сетях Nile и Shasta такие случаи не вызвать по заказу, да ещё нужен кран с тестовыми монетами. Этот ненастоящий узел TRON умеет их все. Он работает на вашем компьютере, отвечает на HTTP-запросы, которые нужны для платежей в USDT и TRX, и подходит для TronWeb, tronpy и любого HTTP-клиента. API-ключ, кран и Docker не нужны.

Комиссия такая же, как в основной сети в декабре 2026 года. Перевод USDT тратит 64 285 энергии, если у получателя уже есть USDT, и 130 285, если нет. Без энергии аккаунт сжигает 6,4285 или 13,0285 TRX и ещё 0,345 TRX, когда бесплатный bandwidth (трафик сети) закончился. Поэтому тесты заметят и кошелёк, на котором мало TRX, и слишком низкий `fee_limit`. Сравнить числа с настоящей сетью можно командой `npm run test:live` в этом репозитории или `npx tron-usdt-fee RECIPIENT`.

```sh
npm install --save-dev tron-mock-node
```

Нужен Node.js 20 или новее (сам tronweb 6.5.3 просит 22.24 или новее). Пакет подключается через `import` и `require`, поэтому работает и с Jest.

## Пример: отправка завершилась по тайм-ауту, но платёж прошёл

Сохраните код в файл `pay.test.mjs`, выполните `npm install --save-dev tronweb tron-mock-node`, затем `node --test pay.test.mjs`.

```js
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { providers, TronWeb } from 'tronweb'
import { startMockNode } from 'tron-mock-node'

// Открытая тестовая фраза из документации Hardhat. Эти ключи есть у всех: не отправляйте на них настоящие деньги.
const PHRASE = 'test test test test test test test test test test test junk'
const shop = TronWeb.fromMnemonic(PHRASE, "m/44'/195'/0'/0/0")
const customer = TronWeb.fromMnemonic(PHRASE, "m/44'/195'/0'/0/1")
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'

// Код, который проверяем. Он создаёт и подписывает перевод один раз, а после ошибки ищет тот же хеш.
async function sendUsdt(tronWeb, to, units) {
  const parameters = [{ type: 'address', value: to }, { type: 'uint256', value: units }]
  const { transaction } = await tronWeb.transactionBuilder.triggerSmartContract(USDT, 'transfer(address,uint256)', { feeLimit: 30_000_000 }, parameters)
  const signed = await tronWeb.trx.sign(transaction)
  try {
    await tronWeb.trx.sendRawTransaction(signed)
  } catch {
    // Результат неизвестен. Второй платёж создавать нельзя.
  }
  return signed.txID
}

test('тайм-аут после того, как узел принял перевод, не приводит к двойной оплате', async (t) => {
  const node = await startMockNode({
    accounts: { [shop.address]: { trx: '100', usdt: '50' }, [customer.address]: { usdt: '1' } },
  })
  t.after(() => node.close())
  const provider = new providers.HttpProvider(node.url, 500) // тайм-аут 500 мс
  const tronWeb = new TronWeb({ fullHost: provider, privateKey: shop.privateKey.slice(2) })

  node.fault('wallet/broadcasttransaction', { type: 'timeout_after_accept' })
  const txid = await sendUsdt(tronWeb, customer.address, 2_000_000)

  assert.deepEqual(await tronWeb.trx.getUnconfirmedTransactionInfo(txid), {}) // в блоке ещё нет
  node.mine()
  const info = await tronWeb.trx.getUnconfirmedTransactionInfo(txid)
  assert.equal(info.receipt.result, 'SUCCESS')

  assert.deepEqual(await tronWeb.trx.getTransactionInfo(txid), {}) // в блоке, но блок не окончательный
  node.solidify()
  assert.equal((await tronWeb.trx.getTransactionInfo(txid)).id, txid)

  const broadcasts = node.requests.filter(({ path }) => path === 'wallet/broadcasttransaction')
  assert.equal(broadcasts.length, 1)
})
```

Адрес USDT здесь такой же, как в основной сети. В проверяемом коде меняется только адрес узла.

Другой пример: [сколько будет стоить перевод USDT, с тестами на энергию, bandwidth и нехватку TRX](https://github.com/Tronergy/tron-mock-node/tree/main/examples/estimate-fee) (на английском).

## Python, PHP, Go и другие языки

Запустите сервер и управляйте им POST-запросами:

```sh
npx tron-mock-node --port 9090
```

```python
import json, urllib.request
from tronpy import Tron
from tronpy.providers import HTTPProvider

NODE = "http://127.0.0.1:9090"
USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
SHOP, CUSTOMER = "TWer2Ygk5TEheHp3TPuYeqxmB6SsGZmaL6", "TPjjvMwjPoDC32V2dGDYTkLH4E5LAtBZ6C"

def mock(action, **body):
    request = urllib.request.Request(f"{NODE}/__mock/{action}", json.dumps(body).encode(), method="POST")
    return json.load(urllib.request.urlopen(request))

mock("reset", accounts={SHOP: {"trx": "10"}})
deposit = mock("transfer", token="USDT", **{"from": CUSTOMER}, to=SHOP, amount="25.5")
mock("mine")

client = Tron(HTTPProvider(NODE))
print(client.get_transaction_info(deposit["txid"])["receipt"]["result"])  # SUCCESS
print(client.get_contract(USDT).functions.balanceOf(SHOP))                # 25500000
```

| Запрос | Тело JSON |
| --- | --- |
| `POST /__mock/mine` | `{"count": 1, "skipSlots": 0}` |
| `POST /__mock/solidify` | `{"blockNumber": 21}` или `{}` для самого нового блока |
| `POST /__mock/time` | `{"ms": 1800000000000}` |
| `POST /__mock/transfer` | `{"token": "USDT", "from": "T...", "to": "T...", "amount": "5", "result": "REVERT"}` |
| `POST /__mock/fault` | `{"path": "wallet/broadcasttransaction", "type": "http_429", "times": 2}` |
| `POST /__mock/lag` | `{"blocks": 3}` |
| `POST /__mock/reset` | `{}` или новые `accounts` и `now`. Они сохранятся до следующего сброса |
| `GET /__mock/requests` | |

Все параметры запуска покажет `npx tron-mock-node --help`.

**tronpy и время.** tronpy берёт время нового перевода с вашего компьютера, а часы ненастоящего узла стоят. Поэтому вызывайте `reset` перед каждым тестом, а `now` и `time` не трогайте, если перевод создаёт tronpy.

## Библиотека для Node.js

`startMockNode({ port, host, now, accounts, txIdCache })` запускает узел. Все параметры необязательные. Аккаунт описывается так: `{ trx: '12.5', usdt: '3', energy: 65000, bandwidth: 0 }`. Адрес, для которого указан только `usdt`, не активирован, как и в настоящей сети.

| Вызов | Что делает |
| --- | --- |
| `node.url` | Адрес для `fullHost` в TronWeb или для `HTTPProvider` в tronpy |
| `node.mine(count, { skipSlots })` | Добавляет блоки с шагом 3 секунды. Сами блоки не появляются. `skipSlots` пропускает слоты перед первым новым блоком |
| `node.solidify(blockNumber)` | Делает блоки окончательными для `/walletsolidity`. Без номера — все |
| `node.setTime(ms)` | Переводит часы вперёд. Следующий блок будет не раньше этого времени |
| `node.addTransfer({ token, from, to, amount, result })` | Чужой перевод для следующего блока, например пополнение. `result`: `SUCCESS`, `REVERT` или `OUT_OF_ENERGY`. Если у отправителя мало денег, узел добавит их сам |
| `node.fault(path, { type, times })` | Следующие запросы по этому пути закончатся сбоем |
| `node.lag(blocks)` | Узел отвечает так, будто не получил последние блоки. `lag(0)` возвращает обычную работу |
| `node.requests` | Все запросы: метод, путь, тело, статус, сбой |
| `node.reset({ accounts, now })` | Новая цепочка. Без параметров аккаунты прежние. Сбои и список запросов очищаются |
| `await node.close()` | Останавливает сервер и обрывает открытые запросы |

### Сбои

| Тип | Что видит клиент | Что происходит с переводом |
| --- | --- | --- |
| `timeout_after_accept` | Ответа нет | Принят и будет в следующем блоке |
| `timeout_before_accept` | Ответа нет | Ничего |
| `drop_after_accept` | Успех | В блок не попадёт и пропадёт, когда истечёт его срок |
| `duplicate` | `DUP_TRANSACTION_ERROR` | Принят. Так бывает, когда прокси отправил запрос дважды |
| `server_busy` | `SERVER_BUSY` | Ничего |
| `http_429` | HTTP 429 с текстом TronGrid | Ничего |
| `http_503` | HTTP 503 с нашим текстом | Ничего |
| `empty` | `{}`, как для неизвестного перевода | Ничего |

`http_429`, `http_503`, `empty` и `timeout_before_accept` работают для любого пути, остальные — только для `wallet/broadcasttransaction`. При тайм-ауте запрос остаётся открытым, пока клиент не сдастся, поэтому поставьте клиенту короткий тайм-аут.

Некоторые случаи получаются без `fault`. Низкий `feeLimit` даёт `OUT_OF_ENERGY`. Если отправить больше USDT, чем есть у отправителя, будет `REVERT`. Добавьте 20 блоков между созданием и отправкой, и узел ответит `TRANSACTION_EXPIRATION_ERROR` (для tronpy нужно 25, причина описана выше).

## Три особенности настоящих узлов

Ненастоящий узел их повторяет. Источник — [код java-tron 4.8.3](https://github.com/tronprotocol/java-tron/blob/GreatVoyage-v4.8.3/framework/src/main/java/org/tron/core/Wallet.java#L516).

1. **`DUP_TRANSACTION_ERROR` не означает, что платёж прошёл.** Если у узла включён кеш хешей, он запоминает хеш раньше, чем проверяет подпись и срок. Отправьте отклонённый перевод на тот же узел ещё раз, и он ответит «Transaction already exists.» Мы видели это в тестовой сети Nile 24 декабря 2026 года с просроченным переводом, с переводом без подписи и с переводом от пустого кошелька. В java-tron кеш по умолчанию выключен. Чтобы здесь было так же, передайте `txIdCache: false`.
2. **`contractRet: "SUCCESS"` из `gettransactionbyid` не означает, что перевод в блоке.** Узел показывает и те переводы, которые ещё ждут, с результатом пробного запуска. Ответ даёт только `gettransactioninfobyid`, в котором есть `blockNumber`.
3. **Перевод может попасть в блок позже своего срока.** Узел сравнивает срок со временем слота после родительского блока. Если слоты пропущены, настоящее время блока больше. Проверить это можно через `skipSlots`.

## Что поддерживается

`/wallet`: `getnowblock`, `getblock`, `getblockbynum`, `getaccount`, `getaccountresource`, `getchainparameters`, `getcontract`, `getsignweight`, `createtransaction`, `triggerconstantcontract`, `estimateenergy`, `triggersmartcontract`, `broadcasttransaction`, `gettransactionbyid`, `gettransactioninfobyid`, `gettransactioninfobyblocknum`.

`/walletsolidity`: `getnowblock`, `getblock`, `getblockbynum`, `getaccount`, `triggerconstantcontract`, `estimateenergy`, `gettransactionbyid`, `gettransactioninfobyid`, `gettransactioninfobyblocknum`.

`estimateenergy` отвечает так же, как TronGrid и PublicNode: узел не поддерживает этот вызов.

Переводы: TRX и USDT через `transfer(address,uint256)`. Чтение: `balanceOf(address)` у USDT.

На всё остальное узел отвечает HTTP 501 и пишет, чего не хватает. Ответов он не выдумывает.

## Ограничения

- **Контракты не выполняются.** Для своего контракта возьмите [`tronbox/tre`](https://hub.docker.com/r/tronbox/tre), частную сеть в Docker, или [`@metamask/java-tron-up`](https://www.npmjs.com/package/@metamask/java-tron-up), который ставит для тестов настоящий java-tron.
- Расход энергии для USDT взят из основной сети 24 декабря 2026 года и сверен 26 декабря: 64 285 для получателя с USDT, 130 285 без USDT, 8 624 при `REVERT`. Сеть может изменить эти числа, а пакет сам их не обновит. Владелец контракта не оплачивает ничего.
- Потраченные энергия и bandwidth со временем не восстанавливаются. Используйте `reset()`.
- При `OUT_OF_ENERGY` текст в `resMessage` и `energy_penalty_total` приблизительные: узел не знает, на какой инструкции закончилась энергия.
- Подписи блоков и переводов из `addTransfer` состоят из нулей. Подписи ваших переводов проверяются.
- У аккаунта один ключ. Мультиподписи, TRC-10, стейкинга, событий (`/v1/...`), gRPC и форков нет.
- В `getaccount` нет времени последнего использования, а в `getcontract` нет байт-кода.
- Тексты ошибок зависят от версии java-tron. Здесь они из 4.8.3, без позиции (`1:12:`) и имени класса Java, которые добавляют некоторые узлы. Сравнивайте коды, а не тексты.
- Числа передавайте числами: `"amount": "7"` в кавычках — ошибка, как и у настоящего узла.
- Сервер слушает 127.0.0.1. `--host 0.0.0.0` открывает его всей вашей сети. Пароля нет, поэтому включайте это только для контейнеров.

## Откуда известно, что ответы как у настоящего узла

В [`test/fixtures`](https://github.com/Tronergy/tron-mock-node/tree/main/test/fixtures) лежат настоящие ответы TronGrid и PublicNode с адресом и временем. Тесты сравнивают поля, типы, тексты ошибок, энергию и комиссии. Хеши переводов и блоков и bandwidth считаются так же, как в java-tron, и сверены с настоящими переводами и блоками. Отказы при отправке сверены с тестовой сетью Nile.

```sh
npm test               # без сети
npm run test:python    # сначала: pip install tronpy
npm run test:live      # снова сравнивает с настоящими узлами, только чтение
```

## Другие инструменты

- [tron-usdt-fee](https://github.com/Tronergy/tron-usdt-fee/blob/main/README.ru.md): сколько будет стоить перевод USDT, для Node.js, Python и Go
- [tron-tx-verdict](https://github.com/Tronergy/tron-tx-verdict): окончателен ли перевод и можно ли платить ещё раз
- [tron-error-explainer](https://github.com/Tronergy/tron-error-explainer): что означает ошибка TRON и что делать дальше
- [tron-permissions](https://github.com/Tronergy/tron-permissions/blob/main/README.ru.md): чтение, сборка и проверка прав мультиподписи

## Кто это сделал

[Tronergy](https://tronergy.io/ru/), сервис аренды энергии TRON. Для тестов мы вам не нужны: узел не обращается к нашим серверам, а энергия в нём бесплатная и ненастоящая. Аренда помогает только в основной сети, если вы часто отправляете USDT и у вас нет TRX в стейкинге. Если вы отправляете редко или энергии на аккаунте хватает, она не нужна. Как арендовать энергию перед выплатой, описано [в документации](https://docs.tronergy.io/ru/docs/guides/payouts).

Проект не связан с TRON и Tether. Лицензия MIT.
