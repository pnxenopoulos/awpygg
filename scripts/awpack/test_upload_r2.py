import hashlib
from io import BytesIO
import json
import os
import unittest
from unittest.mock import Mock, call, patch
from urllib.error import HTTPError

from upload_r2 import check_access, credentials, r2_error


ACCOUNT = "a" * 32
TOKEN_ID = "b" * 32
API = "https://api.cloudflare.com/client/v4"


class BucketAccess(unittest.TestCase):
    @patch("upload_r2.object_head", return_value=None)
    def test_empty_bucket_check_is_read_only(self, head):
        s3 = Mock()
        key = "v1/42/players.v1.awpack"
        check_access(s3, "awpygg", key)
        self.assertEqual(s3.mock_calls, [call.list_objects_v2(Bucket="awpygg", Prefix=key, MaxKeys=1)])
        head.assert_called_once_with(s3, "awpygg", key)

    def test_forbidden_identifies_bucket_and_scope(self):
        error = Mock(operation_name="HeadObject", response={"Error": {"Code": "403", "Message": "private"}})
        message = r2_error("wrong-bucket", error)
        self.assertIn("wrong-bucket", message)
        self.assertIn("--bucket", message)
        self.assertIn("Object Read & Write", message)
        self.assertNotIn("private", message)


def response(status="active", token_id=TOKEN_ID):
    result = {"status": status, "id": token_id}
    return BytesIO(json.dumps({"success": True, "result": result}).encode())


@patch.dict(os.environ, {"R2_ACCOUNT_ID": ACCOUNT}, clear=True)
@patch("upload_r2.urlopen")
class Credentials(unittest.TestCase):
    def test_token_ownership_and_s3_keys(self, request):
        for token, path in [("cfat_example", f"accounts/{ACCOUNT}"), ("cfut_example", "user")]:
            with self.subTest(path=path):
                request.reset_mock()
                request.return_value = response()
                os.environ["CLOUDFLARE_API_TOKEN"] = token
                self.assertEqual(credentials(), (ACCOUNT, TOKEN_ID, hashlib.sha256(token.encode()).hexdigest()))
                request.assert_called_once()
                verify = request.call_args.args[0]
                self.assertEqual(verify.full_url, f"{API}/{path}/tokens/verify")
                self.assertEqual(verify.get_header("Authorization"), "Bearer " + token)
                self.assertNotIn("Authorization", verify.headers)

    def test_legacy_user_token(self, request):
        os.environ["CLOUDFLARE_API_TOKEN"] = "legacy"
        request.side_effect = [HTTPError("", 403, "Forbidden", {}, None), response()]
        self.assertEqual(credentials()[1], TOKEN_ID)
        self.assertEqual([call.args[0].full_url for call in request.call_args_list],
                         [f"{API}/accounts/{ACCOUNT}/tokens/verify", f"{API}/user/tokens/verify"])

    def test_invalid_token_does_not_use_other_keys_or_print_secrets(self, request):
        token = "cfat_private"
        os.environ.update(CLOUDFLARE_API_TOKEN=token, R2_ACCESS_KEY_ID="old", R2_SECRET_ACCESS_KEY="secret")
        for error in (response("expired"), response("disabled"), response(token_id=None),
                      BytesIO(b'{"success":false}'), BytesIO(b"bad JSON"),
                      HTTPError("", 401, token, {}, None), TimeoutError(token)):
            request.side_effect = [error]
            with self.assertRaises(ValueError) as raised:
                credentials()
            self.assertNotIn(token, str(raised.exception))

    def test_old_keys_and_prompts(self, request):
        del os.environ["R2_ACCOUNT_ID"]
        with patch("upload_r2.getpass", side_effect=[ACCOUNT, "key", "secret"]):
            self.assertEqual(credentials(), (ACCOUNT, "key", "secret"))
        os.environ.update(R2_ACCOUNT_ID=ACCOUNT, R2_ACCESS_KEY_ID="key", R2_SECRET_ACCESS_KEY="secret")
        self.assertEqual(credentials(), (ACCOUNT, "key", "secret"))
        request.assert_not_called()

    def test_invalid_account_never_sends_token(self, request):
        os.environ.update(CLOUDFLARE_API_TOKEN="cfat_example", R2_ACCOUNT_ID="invalid")
        with self.assertRaisesRegex(ValueError, "account ID"):
            credentials()
        request.assert_not_called()
