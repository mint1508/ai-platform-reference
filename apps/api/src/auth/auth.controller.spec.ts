import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Repository } from 'typeorm';
import { User } from '../entities';
import { AuthController } from './auth.controller';
import * as password from './password';

describe('AuthController.login', () => {
  it('does the same scrypt work for an unknown email as for a wrong password', async () => {
    const verify = jest.spyOn(password, 'verifyPassword');
    const users = { findOneBy: async () => null } as unknown as Repository<User>;
    const controller = new AuthController(users, new JwtService({ secret: 'test' }));

    await expect(
      controller.login({ email: 'nobody@example.com', password: 'guess' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(verify).toHaveBeenCalledWith('guess', expect.stringMatching(/^scrypt\$131072\$8\$1\$/));
  });
});
