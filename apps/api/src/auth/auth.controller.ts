import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { IsEmail, IsString, MinLength } from 'class-validator';
import { Repository } from 'typeorm';
import { User } from '../entities';
import { AuthGuard, AuthUser, CurrentUser } from './auth.guard';
import { dummyHash, hashPassword, needsRehash, verifyPassword } from './password';

class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(1)
  password!: string;
}

@Controller('auth')
export class AuthController {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly jwt: JwtService,
  ) {}

  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto) {
    const user = await this.users.findOneBy({ email: dto.email.toLowerCase() });
    // Unknown emails are checked against a dummy hash: same error and the same scrypt work, so
    // neither the response nor its timing reveals which accounts exist.
    const valid = await verifyPassword(dto.password, user?.passwordHash ?? (await dummyHash()));
    if (!user || !valid) throw new UnauthorizedException('Invalid email or password');
    if (needsRehash(user.passwordHash)) {
      await this.users.update(user.id, { passwordHash: await hashPassword(dto.password) });
    }
    const accessToken = await this.jwt.signAsync({ sub: user.id, email: user.email });
    return { accessToken, user: { id: user.id, email: user.email, displayName: user.displayName } };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  me(@CurrentUser() user: AuthUser) {
    return user;
  }
}
