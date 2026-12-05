from dataclasses import dataclass

import jwt


@dataclass(frozen=True)
class Caller:
    user_id: str
    workspace_id: str


class AuthError(Exception):
    pass


def verify_internal_token(token: str, secret: str, audience: str, issuer: str) -> Caller:
    """The API mints a short-lived HS256 token per request. User and workspace come only
    from the verified claims, never from the request body."""
    try:
        claims = jwt.decode(token, secret, algorithms=["HS256"], audience=audience,
                            issuer=issuer, options={"require": ["exp", "sub", "wid"]})
    except jwt.PyJWTError as e:
        raise AuthError(str(e)) from e
    return Caller(user_id=str(claims["sub"]), workspace_id=str(claims["wid"]))
