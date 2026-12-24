"""tronpy against the command line server. Run: npm run test:python (needs: pip install tronpy)."""
import json
import pathlib
import re
import subprocess
import urllib.request

from tronpy import Tron
from tronpy.exceptions import UnknownError
from tronpy.keys import PrivateKey
from tronpy.providers import HTTPProvider

CLI = pathlib.Path(__file__).parent.parent / "dist" / "cli.js"
USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
# PUBLIC TEST KEYS: the first two accounts of the phrase "test test ... junk" on the TRON path. Never send money to them.
ALICE = PrivateKey(bytes.fromhex("15f0bbb1774be40b7a8d7965d637f324bda2f711fc5726a3dcc19585c6950954"))
BOB = PrivateKey(bytes.fromhex("9b6ac6a6faf1dc64240f654475a7e668141e4205262367feb7269ef332113929"))
alice, bob = (key.public_key.to_base58check_address() for key in (ALICE, BOB))


def main() -> None:
    server = subprocess.Popen(["node", str(CLI), "--port", "0"], stdout=subprocess.PIPE, text=True)
    try:
        url = re.search(r"http:\S+", server.stdout.readline()).group()

        def control(action: str, **body: object) -> dict:
            request = urllib.request.Request(f"{url}/__mock/{action}", json.dumps(body).encode(), method="POST")
            return json.load(urllib.request.urlopen(request, timeout=5))

        control("reset", accounts={alice: {"trx": "100", "usdt": "50"}, bob: {"trx": "1", "usdt": "1"}})
        client = Tron(HTTPProvider(url, timeout=2))
        usdt = client.get_contract(USDT)
        assert usdt.functions.balanceOf(alice) == 50_000_000

        payment = usdt.functions.transfer.with_owner(alice)(bob, 2_000_000).fee_limit(30_000_000).build().sign(ALICE)
        assert payment.broadcast()["txid"] == payment.txid
        control("mine")
        info = client.get_transaction_info(payment.txid)
        assert info["receipt"]["result"] == "SUCCESS" and info["receipt"]["energy_usage_total"] == 64285
        control("solidify")
        assert client.get_solid_transaction_info(payment.txid)["id"] == payment.txid
        assert usdt.functions.balanceOf(bob) == 3_000_000

        coins = client.trx.transfer(alice, bob, 1_500_000).build().sign(ALICE)
        control("fault", path="wallet/broadcasttransaction", type="timeout_after_accept")
        try:
            coins.broadcast()
        except Exception as error:
            assert "timeout" in type(error).__name__.lower(), error
        else:
            raise AssertionError("the broadcast must time out")
        try:
            coins.broadcast()
        except UnknownError as error:
            assert "exists" in str(error)
        else:
            raise AssertionError("the second broadcast must be a duplicate")
        control("mine")
        assert client.get_account_balance(bob) * 1_000_000 == 2_500_000

        control("reset")
        late = client.trx.transfer(alice, bob, 1).build().sign(ALICE)
        control("mine", count=25)
        try:
            late.broadcast()
        except Exception as error:
            assert "expired" in str(error).lower(), error
        else:
            raise AssertionError("the transaction must be expired")
        print("tronpy: ok")
    finally:
        server.terminate()
        assert server.wait(5) == 0


main()
